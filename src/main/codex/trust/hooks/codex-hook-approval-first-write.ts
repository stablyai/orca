import { readHooksJsonWithRawAsync } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import type { HooksConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { editCodexHookTrust } from '../toml/config-toml-hook-trust-async'
import {
  readHookTrustBlockTexts,
  restoreHookTrustBlockContent,
  upsertHookTrustContent
} from '../toml/config-toml-hook-trust-edit'
import { CODEX_EVENT_NAME_BY_LABEL } from '../../hooks/definitions/codex-hook-identity'
import { parseHookTrustSnapshot, type CodexTrustEntry } from '../toml/config-toml-trust'
import { computeCodexTrustKey as computeTrustKey } from '../identity/codex-trust-identity'

export function missingCodexHookApprovals(
  approvals: readonly CodexTrustEntry[],
  snapshot: ReturnType<typeof parseHookTrustSnapshot>
): CodexTrustEntry[] {
  const trustStates = snapshot.entries()
  const spelled = snapshot.spellings()
  return approvals.filter((entry) => {
    const key = computeTrustKey(entry)
    const state = trustStates.get(key)
    return (
      !spelled(key) ||
      state === undefined ||
      state.trustedHash !== entry.trustedHash ||
      state.enabled !== entry.enabled
    )
  })
}

function holdsEntryAtApprovedSlot(hooks: HooksConfig['hooks'], approval: CodexTrustEntry): boolean {
  const definitions = hooks?.[CODEX_EVENT_NAME_BY_LABEL[approval.eventLabel]]
  const hook = Array.isArray(definitions)
    ? definitions[approval.groupIndex]?.hooks?.[approval.handlerIndex]
    : undefined
  return hook?.command === approval.command
}

/** Approve entries first and restore only Orca's unpublished approvals if writing them fails. */
export async function writeCodexHookApprovalsBeforeEntries(
  tomlPath: string,
  approvals: readonly CodexTrustEntry[],
  writeEntries: () => Promise<void>,
  hooksJsonPath: string
): Promise<void> {
  if (approvals.length === 0) {
    await writeEntries()
    return
  }
  let changed: CodexTrustEntry[] = []
  const before = new Map<string, string[]>()
  await editCodexHookTrust(tomlPath, 'seed', (content) => {
    changed = missingCodexHookApprovals(approvals, parseHookTrustSnapshot(content))
    before.clear()
    for (const entry of changed) {
      const key = computeTrustKey(entry)
      before.set(key, readHookTrustBlockTexts(content, key))
    }
    return upsertHookTrustContent(content, changed)
  })
  try {
    await writeEntries()
  } catch (error) {
    if (changed.length === 0) {
      throw error
    }
    try {
      const { config } = await readHooksJsonWithRawAsync(hooksJsonPath)
      await editCodexHookTrust(tomlPath, 'skip', (content) => {
        const current = parseHookTrustSnapshot(content).entries()
        return restoreHookTrustBlockContent(
          content,
          changed.flatMap((entry) => {
            const key = computeTrustKey(entry)
            const state = current.get(key)
            return !holdsEntryAtApprovedSlot(config?.hooks, entry) &&
              state !== undefined &&
              state.trustedHash === entry.trustedHash &&
              state.enabled === entry.enabled
              ? [{ key, blocks: before.get(key) ?? [] }]
              : []
          })
        )
      })
    } catch (rollbackError) {
      console.warn('[codex-hook-approvals] could not take back hook approvals:', rollbackError)
    }
    throw error
  }
}
