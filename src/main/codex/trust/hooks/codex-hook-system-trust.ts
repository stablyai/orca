import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHookTrustEntries, type CodexHookTrustState } from '../toml/config-toml-trust'
import {
  createCodexUserHookEntry,
  getCodexUserHookMirrorSignature
} from '../../hooks/definitions/codex-hook-identity'
import {
  getTrustedSystemHookHashesByEvent,
  resolveTrustedSystemHookState,
  type TrustedSystemHookSignatureState
} from './codex-system-hook-trust-state'
import { getSystemCodexConfigTomlPath } from '../../hooks/definitions/codex-hook-definition'
import { isPlainRecord } from '#shared/validation/plain-record'

export function getTrustedSystemUserHookSignatures(
  systemConfigPath: string,
  systemHooks: Record<string, HookDefinition[]>,
  isManagedCommand: (command: string | undefined) => boolean
): Map<string, TrustedSystemHookSignatureState> {
  const signatures = new Map<string, TrustedSystemHookSignatureState>()
  let trustEntries: Map<string, CodexHookTrustState>
  try {
    trustEntries = readHookTrustEntries(getSystemCodexConfigTomlPath())
  } catch (error) {
    // Invalid system config disables user-trust mirroring without blocking managed hooks.
    console.warn('[codex-hook-service] failed to read system hook trust entries', error)
    return signatures
  }
  const trustedHashesByEvent = getTrustedSystemHookHashesByEvent(systemConfigPath, trustEntries)
  for (const [eventName, definitions] of Object.entries(systemHooks)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    definitions.forEach((definition, groupIndex) => {
      const hooks =
        isPlainRecord(definition) && Array.isArray(definition.hooks) ? definition.hooks : []
      hooks.forEach((hook, handlerIndex) => {
        if (!isPlainRecord(hook) || isManagedCommand(hook.command)) {
          return
        }
        const entry = createCodexUserHookEntry(
          systemConfigPath,
          eventName,
          groupIndex,
          handlerIndex,
          definition,
          hook
        )
        if (!entry) {
          return
        }
        const state = resolveTrustedSystemHookState(entry, trustEntries, trustedHashesByEvent)
        if (!state) {
          return
        }
        const signature = getCodexUserHookMirrorSignature(entry)
        // Deduplication must keep a hook enabled if any copy is enabled.
        if (state.enabled || !signatures.has(signature)) {
          signatures.set(signature, state)
        }
      })
    })
  }
  return signatures
}
