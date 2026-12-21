import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { wrapPosixHookCommand } from '../../../agent-hooks/installation/commands/posix-hook-command'
import {
  readHooksJsonRemote,
  writeHooksJsonRemote
} from '../../../agent-hooks/installation/configuration/hooks-json-remote'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../../../agent-hooks/installation/remote/hook-text-files-remote'
import { writeManagedScriptRemote } from '../../../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  assertLoadableHookTrustConfig,
  type CodexTrustEntry
} from '../../trust/toml/config-toml-trust'
import { upsertHookTrustContent as upsertHookTrustEntriesInContent } from '../../trust/toml/config-toml-hook-trust-edit'
import {
  CODEX_EVENTS,
  CODEX_EVENT_LABEL,
  buildCodexManagedHook,
  wrapReadablePosixHookCommand
} from '../definitions/codex-hook-definition'
import { getManagedScript } from '../definitions/codex-hook-script'

// Codex does not restore ORCA_AGENT_PANE, so both remote wrappers require ORCA_PANE_KEY.
export function buildCodexRemoteHookCommand(
  remoteScriptPath: string,
  redirectedCodexHome = false
): string {
  return redirectedCodexHome
    ? wrapReadablePosixHookCommand(remoteScriptPath)
    : wrapPosixHookCommand(remoteScriptPath, {}, { acceptScrubSafeAlias: false })
}

export async function installCodexHooksRemote(
  sftp: SFTPWrapper,
  remoteHome: string,
  options?: { codexHomeDir?: string; deferTrustUntilConfigToml?: boolean }
): Promise<AgentHookInstallStatus> {
  const codexHomeBase =
    options?.codexHomeDir?.replace(/\/$/, '') ?? `${remoteHome.replace(/\/$/, '')}/.codex`
  const remoteConfigPath = `${codexHomeBase}/hooks.json`
  const remoteTomlPath = `${codexHomeBase}/config.toml`
  // WSL must match runtime script paths/commands to avoid trust-key races; SSH uses guest-home scripts.
  const redirectedCodexHome = options?.codexHomeDir?.replace(/\/$/, '')
  const remoteScriptPath = redirectedCodexHome
    ? `${redirectedCodexHome}/.orca/agent-hooks/codex-hook.sh`
    : `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/codex-hook.sh`
  try {
    const config = await readHooksJsonRemote(sftp, remoteConfigPath)
    if (!config) {
      return {
        agent: 'codex',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: false,
        detail: 'Could not parse remote Codex hooks.json'
      }
    }

    const command = buildCodexRemoteHookCommand(remoteScriptPath, Boolean(redirectedCodexHome))
    const nextHooks = { ...config.hooks }
    const managedEvents = new Set<string>(CODEX_EVENTS)
    const isManagedCommand = createManagedCommandMatcher('codex-hook.sh')

    for (const [eventName, definitions] of Object.entries(nextHooks)) {
      if (managedEvents.has(eventName) || !Array.isArray(definitions)) {
        continue
      }
      const cleaned = removeManagedCommands(definitions, isManagedCommand)
      if (cleaned.length === 0) {
        delete nextHooks[eventName]
      } else {
        nextHooks[eventName] = cleaned
      }
    }

    const trustEntries: CodexTrustEntry[] = []
    for (const eventName of CODEX_EVENTS) {
      const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
      const cleaned = removeManagedCommands(current, isManagedCommand)
      const hook = buildCodexManagedHook(command, eventName)
      const definition: HookDefinition = { hooks: [hook] }
      nextHooks[eventName] = redirectedCodexHome
        ? [definition, ...cleaned]
        : [...cleaned, definition]
      trustEntries.push({
        sourcePath: remoteConfigPath,
        eventLabel: CODEX_EVENT_LABEL[eventName],
        groupIndex: redirectedCodexHome ? 0 : cleaned.length,
        handlerIndex: 0,
        command,
        timeoutSec: hook.timeout,
        statusMessage: hook.statusMessage,
        // Orca's setting overrides Codex's /hooks off switch for this hook, as local installs do.
        enabled: true
      })
    }

    config.hooks = nextHooks
    // Write scripts/settings before trust so partial writes cannot approve a missing script.
    // SSH scripts use POSIX syntax even on Windows hosts.
    await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
    // Preserve other managers' metadata in the user's remote hooks.json.
    await writeHooksJsonRemote(sftp, remoteConfigPath, { ...config, hooks: nextHooks })
    try {
      for (let attempt = 0; ; attempt++) {
        const existingTomlRaw = await readTextFileRemote(sftp, remoteTomlPath)
        if (existingTomlRaw === null && options?.deferTrustUntilConfigToml === true) {
          return {
            agent: 'codex',
            state: 'installed',
            configPath: remoteConfigPath,
            managedHooksPresent: true,
            detail: 'Trust entries deferred until config.toml is seeded by the launch path'
          }
        }
        const existingToml = existingTomlRaw ?? ''
        const updatedToml = upsertHookTrustEntriesInContent(existingToml, trustEntries)
        if (updatedToml === existingToml) {
          break
        }
        assertLoadableHookTrustConfig(remoteTomlPath, existingToml, updatedToml)
        // A save after the read is kept; redo the edit on it.
        if (
          await writeTextFileRemoteAtomic(sftp, remoteTomlPath, updatedToml, {
            computedFrom: existingTomlRaw
          })
        ) {
          break
        }
        if (attempt === 2) {
          throw new Error(`${remoteTomlPath} kept changing while Orca updated it`)
        }
      }
    } catch (error) {
      return {
        agent: 'codex',
        state: 'error',
        configPath: remoteConfigPath,
        managedHooksPresent: true,
        detail: `Hooks installed but trust entries could not be written: ${
          error instanceof Error ? error.message : String(error)
        }. Run /hooks in Codex on the remote host to approve.`
      }
    }

    return {
      agent: 'codex',
      state: 'installed',
      configPath: remoteConfigPath,
      managedHooksPresent: true,
      detail: null
    }
  } catch (err) {
    return {
      agent: 'codex',
      state: 'error',
      configPath: remoteConfigPath,
      managedHooksPresent: false,
      detail: err instanceof Error ? err.message : String(err)
    }
  }
}
