import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import {
  codexHistorySources,
  codexPhysicalRolloutId
} from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { readRolloutHeader } from '../cleanup/codex-rollout-history-base-header'
import { preferPlainRolloutTwin, rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import { prepareCodexAccountRestartResume } from './codex-legacy-session-resume'
import { archivedCodexRolloutPath, liveCodexRolloutPath } from './codex-rollout-layout'
import { codexRolloutLocation } from './codex-rollout-path-in-home'
import { replaceStaleCodexRolloutPrefix } from './codex-stale-rollout-prefix'

type AccountRestartResumeArgs = Parameters<typeof prepareCodexAccountRestartResume>[0]

/** The rollouts these ones continue from through `history_base`, oldest first. */
async function historyBaseRollouts(home: string, rolloutPaths: string[]): Promise<string[]> {
  const seen = new Set(rolloutPaths.map(codexPhysicalRolloutId))
  const bases: string[] = []
  let sources: ReturnType<typeof codexHistorySources> | undefined
  for (const rolloutPath of rolloutPaths) {
    let path: string | null = rolloutPath
    while (path) {
      const header = await readRolloutHeader(path)
      const base: string | null = header.kind === 'settled' ? header.base : null
      if (!base || seen.has(base)) {
        break
      }
      seen.add(base)
      sources ??= codexHistorySources(rolloutPath, [join(home, 'sessions')])
      // Codex's own resume refusal covers a base this home can't supply.
      path = await sources.then(({ resolve }) => resolve(base)).catch(() => null)
      if (path) {
        bases.push(path)
      }
    }
  }
  return bases.toReversed()
}

async function homeHoldsRollout(home: string, relativePath: string): Promise<boolean> {
  const live = liveCodexRolloutPath(join(home, relativePath))
  for (const path of [live, archivedCodexRolloutPath(live)]) {
    if (path && ((await lstatIfPresent(path)) || (await lstatIfPresent(rolloutTwinPath(path))))) {
      return true
    }
  }
  return false
}

/** Codex refuses to resume a side chat or reverted thread when its home lacks a base rollout. */
export async function installCodexHistoryBases(
  args: Omit<AccountRestartResumeArgs, 'transcriptPath'> & { rolloutPaths: string[] }
): Promise<void> {
  const { rolloutPaths, sourceHome, ...install } = args
  if (
    normalizeRuntimePathForComparison(sourceHome) ===
    normalizeRuntimePathForComparison(install.targetHome)
  ) {
    return
  }
  for (const base of await historyBaseRollouts(sourceHome, rolloutPaths)) {
    const transcriptPath = await preferPlainRolloutTwin(base)
    // The base's real home, since accounts can link their session folders to a shared one.
    const location = codexRolloutLocation(transcriptPath)
    if (!location) {
      continue
    }
    const targetPath = join(install.targetHome, location.tail)
    const targetExists = await lstatIfPresent(targetPath)
    if (!targetExists && !(await homeHoldsRollout(install.targetHome, location.tail))) {
      await prepareCodexAccountRestartResume({
        ...install,
        sourceHome: location.home,
        transcriptPath,
        // A copy would go stale while the base's own chat continues in its home.
        hardlinkOnly: true
      })
    } else if (targetExists) {
      await replaceStaleCodexRolloutPrefix({
        sourcePath: transcriptPath,
        targetPath,
        targetHome: install.targetHome
      })
    }
  }
}

export async function prepareCodexAccountRestartResumeWithBases(
  args: AccountRestartResumeArgs
): Promise<string> {
  await installCodexHistoryBases({ ...args, rolloutPaths: [args.transcriptPath] })
  return prepareCodexAccountRestartResume(args)
}
