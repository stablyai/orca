import {
  hookHasManagedCommand,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJsonWithRaw } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import type { CodexEventLabel, CodexHookTrustWrite } from '../toml/config-toml-trust'
import { getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath } from '../identity/codex-trust-identity'
import {
  createCodexUserHookEntry,
  getCodexUserHookMirrorSignature
} from '../../hooks/definitions/codex-hook-identity'
import {
  CODEX_PLUGIN_ONLY_HOOK_PLACEHOLDERS,
  getConfigPath,
  getSystemConfigPath
} from '../../hooks/definitions/codex-hook-definition'
import { getTrustedSystemUserHookSignatures } from './codex-hook-system-trust'
import type { TrustedSystemHookSignatureState } from './codex-system-hook-trust-state'

type MirroredRuntimeUserHookTrustEntry = {
  entry: CodexHookTrustWrite
  enabled: boolean
}

function commandUsesCodexPluginOnlyPlaceholder(command: string | undefined): boolean {
  return (
    typeof command === 'string' &&
    CODEX_PLUGIN_ONLY_HOOK_PLACEHOLDERS.some((placeholder) => command.includes(placeholder))
  )
}

function removeCodexPluginEnvironmentCommands(definitions: HookDefinition[]): HookDefinition[] {
  // Plugin placeholders do not resolve in plain hooks.json and would cause exit 127.
  return removeManagedCommands(definitions, commandUsesCodexPluginOnlyPlaceholder)
}

export function getRuntimeHooksWithSystemUserHooks(
  runtimeHooks: Record<string, HookDefinition[]> | undefined,
  isManagedCommand: (command: string | undefined) => boolean,
  runtimeConfigPath: string = getConfigPath(),
  preserveStatus = false
): {
  hooks: Record<string, HookDefinition[]>
  trustEntries: MirroredRuntimeUserHookTrustEntry[]
} | null {
  const systemConfigPath = getSystemConfigPath()
  if (systemConfigPath === runtimeConfigPath) {
    return { hooks: { ...runtimeHooks }, trustEntries: [] }
  }

  const { raw: systemRaw, config: systemConfig } = readHooksJsonWithRaw(systemConfigPath)
  if (!systemConfig && (systemRaw === null || preserveStatus)) {
    // Preserve last-known runtime hooks when the system source is unreadable.
    return null
  }
  if (!systemConfig?.hooks && !preserveStatus) {
    return { hooks: {}, trustEntries: [] }
  }

  const nextHooks: Record<string, HookDefinition[]> = {}
  const source = systemConfig?.hooks ?? {}
  const trustedSystemHookSignatures = getTrustedSystemUserHookSignatures(
    systemConfigPath,
    source,
    isManagedCommand
  )
  for (const [eventName, systemDefinitions] of Object.entries(source)) {
    if (!Array.isArray(systemDefinitions)) {
      continue
    }

    const systemUserDefinitions = removeCodexPluginEnvironmentCommands(
      removeManagedCommands(systemDefinitions, isManagedCommand)
    )
    if (systemUserDefinitions.length === 0) {
      continue
    }

    // Rebuild from system hooks so deleted or edited entries cannot survive in the runtime copy.
    nextHooks[eventName] = dedupeHookDefinitions(systemUserDefinitions)
  }

  // Keep this home's existing status groups in place before computing the user's approval positions.
  if (preserveStatus) {
    for (const [event, groups] of Object.entries(runtimeHooks ?? {})) {
      if (!Array.isArray(groups)) {
        continue
      }
      groups.forEach((group, index) => {
        if (!Array.isArray(group?.hooks)) {
          return
        }
        const hooks = group.hooks.filter((hook) => hookHasManagedCommand(hook, isManagedCommand))
        if (hooks.length > 0) {
          const entries = Array.isArray(nextHooks[event]) ? nextHooks[event] : []
          entries.splice(index, 0, { ...group, hooks })
          nextHooks[event] = entries
        }
      })
    }
  }

  return {
    hooks: nextHooks,
    trustEntries: collectMirroredRuntimeUserHookTrustEntries(
      runtimeConfigPath,
      nextHooks,
      trustedSystemHookSignatures,
      isManagedCommand
    )
  }
}

function collectMirroredRuntimeUserHookTrustEntries(
  runtimeConfigPath: string,
  runtimeHooks: Record<string, HookDefinition[]>,
  trustedSystemHookSignatures: ReadonlyMap<string, TrustedSystemHookSignatureState>,
  isManagedCommand: (command: string | undefined) => boolean
): MirroredRuntimeUserHookTrustEntry[] {
  if (trustedSystemHookSignatures.size === 0) {
    return []
  }

  const entries: MirroredRuntimeUserHookTrustEntry[] = []
  const trustSourcePath = getCodexExplicitHomeHookSourcePath(runtimeConfigPath)
  for (const [eventName, definitions] of Object.entries(runtimeHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    definitions.forEach((definition, groupIndex) => {
      const hooks = Array.isArray(definition.hooks) ? definition.hooks : []
      hooks.forEach((hook, handlerIndex) => {
        if (isManagedCommand(hook.command)) {
          return
        }
        const entry = createCodexUserHookEntry(
          trustSourcePath,
          eventName,
          groupIndex,
          handlerIndex,
          definition,
          hook
        )
        if (!entry) {
          return
        }
        const signature = getCodexUserHookMirrorSignature(entry)
        const state = trustedSystemHookSignatures.get(signature)
        if (state !== undefined) {
          entries.push({
            entry: { ...entry, trustedHash: state.trustedHash },
            enabled: state.enabled
          })
        }
      })
    })
  }
  return entries
}

export function moveMirroredRuntimeUserTrustAfterManagedStatusHook(
  entries: readonly MirroredRuntimeUserHookTrustEntry[],
  statusHookLabels: ReadonlySet<CodexEventLabel>
): MirroredRuntimeUserHookTrustEntry[] {
  return entries.map(({ entry, enabled }) => {
    if (!statusHookLabels.has(entry.eventLabel)) {
      return { entry, enabled }
    }
    return {
      entry: { ...entry, groupIndex: entry.groupIndex + 1 },
      enabled
    }
  })
}

function dedupeHookDefinitions(definitions: readonly HookDefinition[]): HookDefinition[] {
  const seen = new Set<string>()
  return definitions.filter((definition) => {
    const key = JSON.stringify(definition)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}
