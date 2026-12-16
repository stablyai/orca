import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { existingHookTarget } from '../agent-hooks/installation/hook-removal-paths'
import type { ManagedAgentHookRemovalOptions } from '../agent-hooks/installation/managed-agent-hook-registry'
import { writeFileDurableIfCurrent } from '../filesystem/durable-file-write'
import {
  AMP_PLUGIN_FILE,
  AMP_PLUGIN_MARKER,
  getAmpPluginSource
} from './agent-status-plugin-source'
import {
  getPluginPath,
  getRemotePluginPath,
  isManagedPlugin,
  readLocalPluginState,
  statusFromState
} from './managed-plugin-install-status'

async function writeTextFileAtomic(
  filePath: string,
  content: string,
  isCurrent: () => boolean | Promise<boolean> = () => true
): Promise<void> {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  if (existsSync(filePath)) {
    try {
      if (readFileSync(filePath, 'utf-8') === content) {
        return
      }
    } catch {}
  }

  await writeFileDurableIfCurrent(
    join(dir, `.${Date.now()}-${randomUUID()}.tmp`),
    filePath,
    content,
    isCurrent
  )
}

export class AmpHookService {
  getStatus(): AgentHookInstallStatus {
    const pluginPath = getPluginPath()
    return statusFromState(pluginPath, readLocalPluginState(pluginPath))
  }

  async install(options?: { shouldContinue?: () => boolean }): Promise<AgentHookInstallStatus> {
    const pluginPath = getPluginPath()
    const state = readLocalPluginState(pluginPath)
    if (state.kind === 'unmanaged' || state.kind === 'error') {
      return statusFromState(pluginPath, state)
    }
    // Checked again before each rename attempt: a plugin the user saved since the read above,
    // or during the Windows retry backoff, must not be replaced.
    const isWritable = async (): Promise<boolean> => {
      let replaceable: boolean
      try {
        replaceable = isManagedPlugin(await readFile(pluginPath, 'utf-8'))
      } catch (error) {
        replaceable = isDefinitiveAbsence(error)
      }
      // Asked last, so hooks disabled during the read still stop the rename.
      return replaceable && (options?.shouldContinue?.() ?? true)
    }
    await writeTextFileAtomic(pluginPath, getAmpPluginSource(), isWritable)
    return this.getStatus()
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remotePluginPath = getRemotePluginPath(remoteHome)
    try {
      const existing = await readTextFileRemote(sftp, remotePluginPath)
      if (existing !== null && !isManagedPlugin(existing)) {
        return statusFromState(remotePluginPath, { kind: 'unmanaged' })
      }
      await writeTextFileRemoteAtomic(sftp, remotePluginPath, getAmpPluginSource())
      return {
        agent: 'amp',
        state: 'installed',
        configPath: remotePluginPath,
        managedHooksPresent: true,
        detail: null
      }
    } catch (error) {
      return {
        agent: 'amp',
        state: 'error',
        configPath: remotePluginPath,
        managedHooksPresent: false,
        detail: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async remove(options?: ManagedAgentHookRemovalOptions): Promise<AgentHookInstallStatus> {
    const pluginPath = getPluginPath()
    const target = await existingHookTarget(pluginPath, 'entry')
    if (!target) {
      return this.getStatus()
    }
    options?.assertApprovedPaths?.('amp', [target])
    const state = readLocalPluginState(target)
    if (state.kind === 'managed') {
      await unlink(target)
      return this.getStatus()
    }
    return statusFromState(pluginPath, state)
  }
}

export const ampHookService = new AmpHookService()

export const _internals = {
  AMP_PLUGIN_FILE,
  AMP_PLUGIN_MARKER,
  getAmpPluginSource,
  getPluginPath,
  getRemotePluginPath,
  isManagedPlugin
}
