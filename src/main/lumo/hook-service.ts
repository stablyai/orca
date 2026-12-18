import { lstat, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { isCrashBlankedFileContent } from '../../shared/file-content/blank-file-content'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { wrapPosixHookCommand } from '../agent-hooks/installation/commands/posix-hook-command'
import { wrapWindowsBatchHookCommand } from '../agent-hooks/installation/commands/windows-direct-cmd-hook-command'
import {
  parseHooksJsonText,
  type HooksJsonSnapshot
} from '../agent-hooks/installation/configuration/hooks-json-read'
import {
  readHooksJsonRemoteWithRaw,
  writeHooksJsonRemote
} from '../agent-hooks/installation/configuration/hooks-json-remote'
import {
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { HOOK_PARENT_CAPTURE } from '../agent-hooks/installation/scripts/hook-process-capture'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import {
  refreshManagedScriptIfPresent,
  restoreManagedScript
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { LUMO_HOOK_EVENTS, updateLumoHooks } from './hook-config'
import { getLumoHookScript } from './hook-script'

function getConfigPath(): string {
  return join(
    resolveAbsoluteDirOverride(process.env.LUMO_HOME, join(homedir(), '.lumo')),
    'hooks.json'
  )
}

function getScriptPath(): string {
  return getSharedManagedScriptPath(process.platform === 'win32' ? 'lumo-hook.cmd' : 'lumo-hook.sh')
}

function getPosixCommand(scriptPath: string): string {
  return HOOK_PARENT_CAPTURE + wrapPosixHookCommand(scriptPath)
}

function hookError(
  configPath: string,
  detail = 'Could not parse Lumo hooks.json'
): AgentHookInstallStatus {
  return { agent: 'lumo', state: 'error', configPath, managedHooksPresent: false, detail }
}

async function readLocalHooks(configPath: string): Promise<HooksJsonSnapshot> {
  let raw: string
  try {
    raw = await readFile(configPath, 'utf8')
  } catch (error) {
    return { raw: null, config: isDefinitiveAbsence(error) ? {} : null }
  }
  if (!isCrashBlankedFileContent(raw)) {
    return { raw, config: parseHooksJsonText(raw) }
  }
  try {
    const backupPath = `${await realpath(configPath)}.bak`
    const config = (await lstat(backupPath)).isFile()
      ? parseHooksJsonText(await readFile(backupPath, 'utf8'))
      : null
    return { raw, config }
  } catch {
    return { raw, config: null }
  }
}

async function getStatus(): Promise<AgentHookInstallStatus> {
  const configPath = getConfigPath()
  const { raw, config } = await readLocalHooks(configPath)
  if (isCrashBlankedFileContent(raw)) {
    return hookError(configPath)
  }
  const result = updateLumoHooks(config)
  if (!result) {
    return hookError(configPath)
  }
  const missing = LUMO_HOOK_EVENTS.filter((event) => !result.present.has(event))
  const managedHooksPresent = result.present.size > 0
  return {
    agent: 'lumo',
    configPath,
    managedHooksPresent,
    state: !managedHooksPresent ? 'not_installed' : missing.length ? 'partial' : 'installed',
    detail:
      managedHooksPresent && missing.length
        ? `Managed hook missing for events: ${missing.join(', ')}`
        : null
  }
}

function updateLocalHooks(
  action: 'install' | 'remove',
  shouldContinue?: () => boolean
): Promise<AgentHookInstallStatus> {
  const configPath = getConfigPath()
  return withHooksJsonPathLock(configPath, async () => {
    const { raw, config } = await readLocalHooks(configPath)
    const scriptPath = getScriptPath()
    const command =
      process.platform === 'win32'
        ? wrapWindowsBatchHookCommand(scriptPath)
        : getPosixCommand(scriptPath)
    const result = updateLumoHooks(config, action === 'install' ? command : undefined)
    if (!result) {
      return hookError(configPath)
    }
    if (shouldContinue?.() === false) {
      return getStatus()
    }
    if (action === 'install') {
      await restoreManagedScript(scriptPath, getLumoHookScript())
    }
    if (action === 'install' || result.present.size > 0) {
      await writeHooksJsonAsync(configPath, result.config, { expectedRaw: raw, shouldContinue })
    }
    return getStatus()
  })
}

async function installRemote(
  sftp: SFTPWrapper,
  remoteHome: string,
  lumoHomeDir?: string
): Promise<AgentHookInstallStatus> {
  const home = resolveAbsoluteDirOverride(lumoHomeDir, posix.join(remoteHome, '.lumo'), 'linux')
  const configPath = posix.join(home, 'hooks.json')
  const scriptPath = posix.join(remoteHome, '.orca/agent-hooks/lumo-hook.sh')
  const command = getPosixCommand(scriptPath)
  try {
    await writeManagedScriptRemote(sftp, scriptPath, getLumoHookScript('posix'))
    for (let attempt = 0; attempt < 3; attempt++) {
      const { raw, config } = await readHooksJsonRemoteWithRaw(sftp, configPath)
      const result = updateLumoHooks(config, command)
      if (!result) {
        return hookError(configPath)
      }
      if (await writeHooksJsonRemote(sftp, configPath, result.config, { computedFrom: raw })) {
        return {
          agent: 'lumo',
          configPath,
          state: 'installed',
          managedHooksPresent: true,
          detail: null
        }
      }
    }
    return hookError(configPath, `${configPath} kept changing while Orca updated it`)
  } catch (error) {
    return hookError(configPath, error instanceof Error ? error.message : String(error))
  }
}

export const lumoHookService = {
  getStatus,
  install: (options?: { shouldContinue?: () => boolean }) =>
    updateLocalHooks('install', options?.shouldContinue),
  remove: () => updateLocalHooks('remove'),
  installRemote,
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getScriptPath(), getLumoHookScript())
  }
}
