import {
  CODEX_HOOK_LAUNCH_WAIT_MS,
  readEveryKnownCodexHookHashes,
  readKnownCodexHookAnswer,
  readKnownCodexHookAnswerAsync,
  resolveCodexHookAnswerForLaunch
} from '../../trust/hooks/codex-hook-hash-lookup'
import { getInPlaceCodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import { waitForCodexHookRemoval } from './codex-hook-reconcile'
import {
  reconcileCodexHookEntriesInHome,
  removeRealHomeCodexHookForOptOut
} from './codex-real-home-hook-install'

// Preserve the account's hooks and approvals; only a Codex launch waits for hash resolution.
export async function reconcileCodexAccountHomeHook(
  homePath: string,
  isEnabled: () => boolean,
  launchesCodex: boolean
): Promise<void> {
  const home = getInPlaceCodexHookHome(homePath)
  if (!isEnabled()) {
    await removeRealHomeCodexHookForOptOut(readEveryKnownCodexHookHashes(), home)
    return
  }
  const removal = waitForCodexHookRemoval()
  if (removal && (!(await removal) || !isEnabled())) {
    return
  }
  const answer =
    (await resolveCodexHookAnswerForLaunch(launchesCodex ? CODEX_HOOK_LAUNCH_WAIT_MS : 0)) ??
    (launchesCodex ? await readKnownCodexHookAnswerAsync() : readKnownCodexHookAnswer())
  if (answer?.kind === 'refused' || (answer?.kind === 'pending' && answer.codexMissing)) {
    return
  }
  await reconcileCodexHookEntriesInHome(home, {
    hashes: answer?.kind === 'hashes' ? answer.hashes : null,
    isEnabled,
    convertOlderForms: false
  })
}
