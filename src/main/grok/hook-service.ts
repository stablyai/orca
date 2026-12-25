import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { resolveGrokHomeDir } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { isCrashBlankedFileContent } from '../../shared/file-content/blank-file-content'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { isOrcaOwnedRemnant, removeManagedGrokHookEntries } from './grok-hook-config-cleanup'
import { removeGrokHookBackupEntriesAsync } from './grok-hook-backup-cleanup'
import { buildInstalledGrokConfig, GROK_EVENTS } from './grok-hook-config'
import { installRemoteGrokHook } from './grok-hook-remote-install'
import {
  getGrokManagedCommand,
  getGrokManagedScript,
  getGrokManagedScriptFileName,
  getGrokManagedScriptPath
} from './grok-hook-script'
import {
  isGrokHookConfigSymlink,
  readGrokHookConfigSnapshot,
  removeGrokHookConfigIfUnchanged,
  writeGrokHookConfigIfUnchanged
} from './grok-hook-config-file'
import {
  hasRegisteredGrokHookOwner,
  registerGrokHookOwner,
  releaseGrokHookOwnerAndCheckForPeers,
  unregisterGrokHookOwnerSync
} from './grok-hook-owners'
import {
  clearGrokSymlinkCleanupMarker,
  matchesRecordedGrokSymlinkCleanup,
  recordGrokSymlinkCleanup
} from './grok-hook-symlink-cleanup-marker'

function getConfigPath(): string {
  // Use Grok's selected home and a dedicated managed file so unrelated user hook files stay untouched.
  return join(resolveGrokHomeDir(), 'hooks', 'orca-status.json')
}

function isSymbolicLinkSync(configPath: string): boolean {
  try {
    return lstatSync(configPath).isSymbolicLink()
  } catch {
    return false
  }
}

function readGrokHookConfigRawSync(configPath: string): string | null {
  try {
    return readFileSync(configPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

function notInstalledStatus(
  configPath: string,
  detail: string | null = null
): AgentHookInstallStatus {
  return {
    agent: 'grok',
    state: detail ? 'error' : 'not_installed',
    configPath,
    managedHooksPresent: false,
    detail
  }
}

const PARSE_ERROR_DETAIL = 'Could not parse Grok hook config'

export class GrokHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getGrokManagedScriptPath(), getGrokManagedScript())
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getGrokManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const command = getGrokManagedCommand(scriptPath)
    const missing: string[] = []
    let presentCount = 0
    for (const event of GROK_EVENTS) {
      const definitions = Array.isArray(config.hooks?.[event.eventName])
        ? config.hooks![event.eventName]!
        : []
      const hasCommand = definitions.some((definition) =>
        (definition.hooks ?? []).some((hook) => hook.command === command)
      )
      if (hasCommand) {
        presentCount += 1
      } else {
        missing.push(event.eventName)
      }
    }

    const managedHooksPresent = presentCount > 0
    let state: AgentHookInstallState
    let detail: string | null
    if (missing.length === 0) {
      state = 'installed'
      detail = null
    } else if (presentCount === 0) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      detail = `Managed hook missing for events: ${missing.join(', ')}`
    }
    return { agent: 'grok', state, configPath, managedHooksPresent, detail }
  }

  install(options?: { userInitiated?: boolean }): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getGrokManagedScriptPath()
    const snapshot = readHooksJsonWithRaw(configPath)
    const { config, unparsable } = snapshot
    if (!config) {
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    // Empty configs mean user opt-out unless explicitly re-enabled or matched to Orca's own symlink-cleanup marker.
    const configIsSymlink = isSymbolicLinkSync(configPath)
    const reinstallsOwnSymlinkCleanup =
      configIsSymlink &&
      snapshot.raw !== null &&
      matchesRecordedGrokSymlinkCleanup(configPath, snapshot.raw)
    if (
      options?.userInitiated !== true &&
      snapshot.raw !== null &&
      Object.keys(config.hooks ?? {}).length === 0 &&
      !reinstallsOwnSymlinkCleanup
    ) {
      return this.getStatus()
    }

    buildInstalledGrokConfig(
      config,
      getGrokManagedCommand(scriptPath),
      getGrokManagedScriptFileName()
    )
    writeManagedScript(scriptPath, getGrokManagedScript())
    mkdirSync(dirname(configPath), { recursive: true })
    if (readGrokHookConfigRawSync(configPath) !== snapshot.raw) {
      return notInstalledStatus(configPath, 'Grok hook config changed during installation')
    }
    const ownsWindowsHook = process.platform === 'win32'
    try {
      if (ownsWindowsHook) {
        registerGrokHookOwner()
      }
      writeHooksJson(configPath, config)
      if (configIsSymlink) {
        clearGrokSymlinkCleanupMarker(configPath)
      }
      return this.getStatus()
    } catch (error) {
      if (ownsWindowsHook) {
        unregisterGrokHookOwnerSync()
      }
      throw error
    }
  }

  async installRemote(
    sftp: SFTPWrapper,
    remoteHome: string,
    remoteGrokHome?: string
  ): Promise<AgentHookInstallStatus> {
    return await installRemoteGrokHook(
      sftp,
      remoteHome,
      remoteGrokHome,
      getGrokManagedScript('posix')
    )
  }

  async remove(): Promise<AgentHookInstallStatus> {
    const configPath = getConfigPath()
    if (process.platform === 'win32') {
      unregisterGrokHookOwnerSync()
    }
    clearGrokSymlinkCleanupMarker(configPath)
    const snapshot = readHooksJsonWithRaw(configPath)
    const config = snapshot.config
    if (!config) {
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, snapshot.unparsable)
    }
    if (snapshot.raw === null) {
      return notInstalledStatus(configPath)
    }
    const cleanup = removeManagedGrokHookEntries(config, getGrokManagedScriptFileName())
    const crashBlanked = isCrashBlankedFileContent(snapshot.raw)
    if (!cleanup.removedAny && !crashBlanked) {
      return notInstalledStatus(configPath)
    }
    if (readGrokHookConfigRawSync(configPath) !== snapshot.raw) {
      return notInstalledStatus(configPath, 'Grok hook config changed during cleanup')
    }
    // Preserve user-owned symlinks and recovered user opt-outs instead of unlinking.
    if (
      cleanup.removedAny &&
      isOrcaOwnedRemnant(cleanup.config) &&
      !isSymbolicLinkSync(configPath)
    ) {
      rmSync(configPath, { force: true })
    } else {
      writeHooksJson(configPath, cleanup.config)
    }
    if (cleanup.removedAny) {
      await removeGrokHookBackupEntriesAsync(configPath)
    }
    return notInstalledStatus(configPath)
  }

  async removeAsync(): Promise<AgentHookInstallStatus> {
    const configPath = getConfigPath()
    const ownsWindowsHook = process.platform === 'win32'
    let peerOwnsWindowsHook = false
    const releaseOwner = async (): Promise<boolean> => {
      peerOwnsWindowsHook = await releaseGrokHookOwnerAndCheckForPeers()
      return !peerOwnsWindowsHook
    }
    const mutationOptions = ownsWindowsHook
      ? {
          beforeHold: releaseOwner,
          shouldCommit: async () => !(await hasRegisteredGrokHookOwner())
        }
      : undefined
    const snapshot = await readGrokHookConfigSnapshot(configPath, { recoverCrashBackup: true })
    if (!snapshot.config) {
      if (ownsWindowsHook) {
        await releaseOwner()
      }
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, snapshot.unparsable)
    }
    if (snapshot.raw === null) {
      if (ownsWindowsHook) {
        await releaseOwner()
      }
      return notInstalledStatus(configPath)
    }
    const cleanup = removeManagedGrokHookEntries(snapshot.config, getGrokManagedScriptFileName())
    const crashBlanked = isCrashBlankedFileContent(snapshot.raw)
    if (!cleanup.removedAny && !crashBlanked) {
      if (ownsWindowsHook) {
        await releaseOwner()
      }
      return notInstalledStatus(configPath)
    }
    const configIsSymlink = await isGrokHookConfigSymlink(configPath)
    const unlinkable = cleanup.removedAny && isOrcaOwnedRemnant(cleanup.config) && !configIsSymlink
    const serialized = `${JSON.stringify(cleanup.config, null, 2)}\n`
    const updated = unlinkable
      ? await removeGrokHookConfigIfUnchanged(configPath, snapshot.raw, mutationOptions)
      : await writeGrokHookConfigIfUnchanged(configPath, snapshot.raw, serialized, mutationOptions)
    if (peerOwnsWindowsHook) {
      return this.getStatus()
    }
    if (updated && configIsSymlink && cleanup.removedAny) {
      await recordGrokSymlinkCleanup(configPath, serialized)
    }
    if (updated && cleanup.removedAny) {
      await removeGrokHookBackupEntriesAsync(configPath)
    }
    return updated
      ? notInstalledStatus(configPath)
      : notInstalledStatus(configPath, 'Grok hook config changed during cleanup')
  }
}

export const grokHookService = new GrokHookService()
