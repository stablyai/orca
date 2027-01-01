import type {
  HookCommandConfig,
  HookDefinition
} from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { createCodexUserHookEntry } from '../../hooks/definitions/codex-hook-identity'
import { moveHookTrustEntries, type CodexHookPosition } from '../toml/config-toml-trust'
import { computeCodexTrustKey as computeTrustKey } from '../identity/codex-trust-identity'
import { isPlainRecord } from '#shared/validation/plain-record'

type HooksByEvent = Record<string, HookDefinition[]>

type CodexUserHookTrustMove = {
  oldKey: string
  newKey: string
}

function entriesByHookObject(
  sourcePath: string,
  hooksByEvent: HooksByEvent
): Map<HookCommandConfig, CodexHookPosition> {
  const result = new Map<HookCommandConfig, CodexHookPosition>()
  for (const [eventName, definitions] of Object.entries(hooksByEvent)) {
    if (!Array.isArray(definitions)) {
      continue
    }
    definitions.forEach((definition, groupIndex) => {
      // hooks.json is user-editable, so an entry may be null.
      if (!isPlainRecord(definition) || !Array.isArray(definition.hooks)) {
        return
      }
      definition.hooks.forEach((hook, handlerIndex) => {
        if (!isPlainRecord(hook)) {
          return
        }
        const entry = createCodexUserHookEntry(
          sourcePath,
          eventName,
          groupIndex,
          handlerIndex,
          definition,
          hook
        )
        if (entry) {
          result.set(hook, entry)
        }
      })
    })
  }
  return result
}

function getMovedCodexUserHookTrust(
  sourcePath: string,
  beforeHooks: HooksByEvent,
  afterHooks: HooksByEvent
): CodexUserHookTrustMove[] {
  const before = entriesByHookObject(sourcePath, beforeHooks)
  const after = entriesByHookObject(sourcePath, afterHooks)
  const moves: CodexUserHookTrustMove[] = []
  for (const [hook, oldEntry] of before) {
    const newEntry = after.get(hook)
    if (!newEntry) {
      continue
    }
    const oldKey = computeTrustKey(oldEntry)
    const newKey = computeTrustKey(newEntry)
    if (oldKey !== newKey) {
      moves.push({ oldKey, newKey })
    }
  }
  return moves
}

export function mutateRealHomeHooksPreservingUserTrust(args: {
  /** Include spelled and resolved paths for symlinked homes. */
  sourcePaths: readonly string[]
  tomlPath: string
  beforeHooks: HooksByEvent
  afterHooks: HooksByEvent
  writeHooks: () => void
}): void {
  const moves = args.sourcePaths.flatMap((sourcePath) =>
    getMovedCodexUserHookTrust(sourcePath, args.beforeHooks, args.afterHooks)
  )
  args.writeHooks()
  try {
    moveHookTrustEntries(args.tomlPath, moves)
  } catch (error) {
    // Keep the requested hooks write; Codex can ask the user to reapprove moved hooks.
    console.warn('[codex-user-hook-trust] could not move shifted user hook trust:', error)
  }
}
