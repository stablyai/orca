import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { locateCodexAccountRollout } from '../rollouts/codex-account-rollout-locator'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  isRolloutTwinKeptFromStore,
  rolloutTwinPath
} from '../rollouts/codex-rollout-compressed-twin'
import { findCodexStoreRollout } from '../rollouts/codex-store-rollout'
import { prepareCodexAccountRestartResume } from './codex-legacy-session-resume'

/** Codex resumes a thread only from a rollout in its own CODEX_HOME, and the background history
 *  bridge may not have linked it yet, so a chat moving accounts brings its rollout along first. */
export async function moveCodexThreadIntoAccountHome(args: {
  threadId: string
  /** Where the chat last ran; searched before every other known Codex home. */
  fromHome: string
  toHome: string
}): Promise<void> {
  // No staleness probe: even a stale target `.zst` holds the path a compressed source needs.
  const inTarget = await locateCodexAccountRollout(join(args.toHome, 'sessions'), args.threadId, {
    includeCompressed: true
  })
  if (inTarget && !inTarget.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    return
  }
  const inSource = await findCodexStoreRollout(join(args.fromHome, 'sessions'), args.threadId)
  // A target `.zst` lets only a plain copy join beside it.
  const source = inTarget && inSource?.endsWith(COMPRESSED_ROLLOUT_SUFFIX) ? null : inSource
  const found = source ?? (await resolveSessionFilePath('codex', args.threadId))
  if (!found) {
    // Never saved; Codex's own resume refusal decides what happens next.
    return
  }
  // A bridged symlink names its source; the file itself is what gets linked or copied.
  const transcriptPath = await realpath(found)
  // Codex reads a plain rollout first, so one joins a compressed target only with newer turns.
  if (inTarget && (await isRolloutTwinKeptFromStore(transcriptPath, rolloutTwinPath(inTarget)))) {
    return
  }
  await prepareCodexAccountRestartResume({
    // <home>/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
    sourceHome: resolve(transcriptPath, '../../../../..'),
    transcriptPath,
    targetHome: args.toHome,
    systemCodexHomePath: getSystemCodexHomePath()
  })
}
