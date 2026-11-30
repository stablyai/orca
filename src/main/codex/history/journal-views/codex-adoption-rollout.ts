import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { forEachSessionFile } from '../../../ai-vault/discovery/session-scanner-discovery'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { readIndexedCodexRollout } from '../../../foreign-sqlite-readers/codex-rollout-reader-client'
import {
  codexLogicalRolloutId,
  codexPhysicalRolloutId
} from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { readCodexRolloutSessionMetaId } from '../rollouts/codex-rollout-session-meta'

export async function findCodexAdoptionRollout(
  store: string,
  providerSessionId: string,
  strictErrors?: boolean
): Promise<string | null> {
  const fallbackOptions = { codexSessionsDirs: [store], strictErrors }
  if (isWslUncPath(store)) {
    return resolveSessionFilePath('codex', providerSessionId, fallbackOptions)
  }

  const home = dirname(store)
  const indexed = await findIndexedCodexAdoptionRollout(store, providerSessionId)
  if (indexed) {
    return indexed
  }

  // Filename order cannot distinguish a current continuation from a replaced branch.
  const id = providerSessionId.toLowerCase()
  let hasContinuation = false
  for (const root of [store, join(home, 'archived_sessions')]) {
    await forEachSessionFile(
      root,
      'codex',
      [],
      {
        extensions: new Set(['.jsonl', '.zst']),
        filePredicate: (path) => codexLogicalRolloutId(path) === id,
        strictErrors
      },
      (path) => {
        hasContinuation ||= codexPhysicalRolloutId(path) !== id
      }
    )
  }
  if (hasContinuation) {
    throw new Error('Codex could not confirm the current saved history for this conversation.')
  }
  return resolveSessionFilePath('codex', providerSessionId, fallbackOptions)
}

export async function findIndexedCodexAdoptionRollout(store: string, id: string) {
  const indexed = await readIndexedCodexRollout(dirname(store), id)
  if (!isAbsolute(indexed) || codexLogicalRolloutId(indexed) !== id.toLowerCase()) {
    return null
  }
  const [root, candidate] = await Promise.all([
    realpath(store).catch(() => null),
    realpath(indexed).catch(() => null)
  ])
  return root &&
    candidate &&
    isDescendantOrEqualExact(candidate, root) &&
    (await readCodexRolloutSessionMetaId(candidate)) === id
    ? candidate
    : null
}
