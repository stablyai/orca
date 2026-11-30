import { realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { needsWslHostResolution } from '../../../native-chat/transcript-discovery/host-readable-transcript-path'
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

  const indexed = await findIndexedCodexAdoptionRollout(store, providerSessionId)
  if (indexed) {
    return indexed
  }

  // Filename order cannot distinguish a current continuation from a replaced branch.
  const id = providerSessionId.toLowerCase()
  let hasContinuation = false
  for (const root of codexAdoptionRoots(store)) {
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
    throw agentSessionRefusalError(
      'agent_session_identity_required',
      { reason: 'transcriptCurrentUnconfirmed' },
      'Codex could not confirm the current saved history for this conversation.'
    )
  }
  return resolveSessionFilePath('codex', providerSessionId, fallbackOptions)
}

function codexAdoptionRoots(store: string): [string, string] {
  return [store, join(dirname(store), 'archived_sessions')]
}

async function findIndexedCodexAdoptionRollout(store: string, id: string) {
  const indexed = await readIndexedCodexRollout(dirname(store), id)
  if (!isAbsolute(indexed) || codexLogicalRolloutId(indexed) !== id.toLowerCase()) {
    return null
  }
  const candidate = await admitCodexAdoptionPath({ store, transcriptPath: indexed })
  return candidate && (await readCodexRolloutSessionMetaId(candidate)) === id ? candidate : null
}

export async function admitCodexAdoptionPath({
  store,
  transcriptPath
}: {
  store: string
  transcriptPath: string
}): Promise<string | null> {
  if (
    !isAbsolute(store) ||
    !isAbsolute(transcriptPath) ||
    isWslUncPath(store) ||
    isWslUncPath(transcriptPath) ||
    needsWslHostResolution(transcriptPath)
  ) {
    return null
  }
  const [candidate, ...roots] = await Promise.all(
    [transcriptPath, ...codexAdoptionRoots(store)].map((path) => realpath(path).catch(() => null))
  )
  return candidate &&
    roots.some((root) => root !== null && isDescendantOrEqualExact(candidate, root))
    ? candidate
    : null
}
