import { lstat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { isLegacySharedCodexHome } from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { readCodexStateDbBackfillStatusOffMain } from '../../codex/history/index/codex-state-db-off-main'
import { preferPlainRolloutTwin } from '../../codex/history/rollouts/codex-rollout-compressed-twin'
import { parseCodexRolloutThreadId } from '../../codex/history/rollouts/codex-rollout-thread-id'
import { localCodexGoneRunPath } from '../../codex/structured/threads/codex-gone-run-rollout'
import { readCodexRolloutPathFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { admitTranscriptPath } from '../transcript-discovery/transcript-path-admission'
import { codexPhysicalRolloutId } from '../transcript-history/codex/codex-rollout-history-source'

/** Consult the account that will resume the thread, after any legacy copy or account switch. */
export async function indexedCodexAdoptionPath(
  store: string,
  id: string,
  original: string,
  signal?: AbortSignal
): Promise<string | null> {
  const threadId = id.toLowerCase()
  if (
    !localCodexGoneRunPath(store) ||
    basename(store) !== 'sessions' ||
    codexPhysicalRolloutId(original) !== threadId ||
    !(await admitTranscriptPath(store, original))
  ) {
    return null
  }
  const home = dirname(store)
  const status = await readCodexStateDbBackfillStatusOffMain(home, signal)
  if (status.kind !== 'complete' && status.kind !== 'not-tracked' && status.kind !== 'incomplete') {
    return null
  }
  const candidate = localCodexGoneRunPath(
    await readCodexRolloutPathFromWorker(status.stateDbPath, id)
  )
  signal?.throwIfAborted()
  if (!candidate || parseCodexRolloutThreadId(candidate)?.threadId !== threadId) {
    return null
  }
  const admitted = await admitTranscriptPath(store, candidate)
  const physicalId = codexPhysicalRolloutId(candidate)
  if (
    !admitted ||
    !physicalId ||
    physicalId === threadId ||
    basename(admitted.path) !== basename(candidate)
  ) {
    return null
  }
  const path = await preferPlainRolloutTwin(admitted.path, (file) => lstat(file, { bigint: true }))
  if (path.endsWith('.zst') && isLegacySharedCodexHome(home)) {
    return null
  }
  return (await lstat(path)).isFile() ? path : null
}
