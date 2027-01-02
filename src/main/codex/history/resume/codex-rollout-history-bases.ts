import { join } from 'node:path'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { lstatIfPresent } from '../bridges/codex-legacy-session-copy-name-ops'
import { refreshShortHistoryBase } from './codex-refresh-history-base'
import {
  codexHistorySources,
  codexPhysicalRolloutId
} from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import { readRolloutHeader } from '../cleanup/codex-rollout-history-base-header'
import { preferPlainRolloutTwin, rolloutTwinPath } from '../rollouts/codex-rollout-compressed-twin'
import { prepareCodexAccountRestartResume } from './codex-legacy-session-resume'
import { archivedCodexRolloutPath, liveCodexRolloutPath } from './codex-rollout-layout'
import { codexRolloutLocation } from './codex-rollout-path-in-home'

type AccountRestartResumeArgs = Parameters<typeof prepareCodexAccountRestartResume>[0]

type HistoryBase = { path: string; requiredBytes: number }

/** The rollouts these ones continue from through `history_base`, oldest first. */
async function historyBaseRollouts(home: string, rolloutPaths: string[]): Promise<HistoryBase[]> {
  const seen = new Set(rolloutPaths.map(codexPhysicalRolloutId))
  const bases = new Map<string, HistoryBase>()
  let sources: ReturnType<typeof codexHistorySources> | undefined
  for (const rolloutPath of rolloutPaths) {
    let path: string | null = rolloutPath
    while (path) {
      const header = await readRolloutHeader(path)
      if (header.kind !== 'settled' || !header.base) {
        break
      }
      const base: string = header.base
      const requiredBytes = header.baseEndByteOffset ?? 0
      const previous = bases.get(base)
      if (previous) {
        previous.requiredBytes = Math.max(previous.requiredBytes, requiredBytes)
      }
      if (seen.has(base)) {
        break
      }
      seen.add(base)
      sources ??= codexHistorySources(rolloutPath, [join(home, 'sessions')])
      // Codex's own resume refusal covers a base this home can't supply.
      path = await sources.then(({ resolve }) => resolve(base)).catch(() => null)
      if (path) {
        bases.set(base, { path, requiredBytes })
      }
    }
  }
  return [...bases.values()].toReversed()
}

async function prepareExistingBase(
  { targetHome, checkNamed }: Omit<AccountRestartResumeArgs, 'transcriptPath'>,
  { home, tail }: NonNullable<ReturnType<typeof codexRolloutLocation>>,
  sourcePath: string,
  requiredBytes: number
): Promise<boolean> {
  const live = liveCodexRolloutPath(join(targetHome, tail))
  for (const path of [live, archivedCodexRolloutPath(live)]) {
    if (!path) {
      continue
    }
    const target = await lstatIfPresent(path)
    if (!target) {
      if (await lstatIfPresent(rolloutTwinPath(path))) {
        return true
      }
      continue
    }
    if (
      !path.endsWith('.zst') &&
      target.size < requiredBytes &&
      normalizeRuntimePathForComparison(home) !== normalizeRuntimePathForComparison(targetHome)
    ) {
      await checkNamed?.()
      // Leave an uncertain or busy parent to Codex's existing resume behavior.
      await refreshShortHistoryBase({
        sourceHome: home,
        sourcePath,
        targetHome,
        targetPath: path,
        target,
        requiredBytes,
        checkNamed
      })
    }
    return true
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
    const transcriptPath = await preferPlainRolloutTwin(base.path)
    // The base's real home, since accounts can link their session folders to a shared one.
    const location = codexRolloutLocation(transcriptPath)
    if (
      location &&
      !(await prepareExistingBase(args, location, transcriptPath, base.requiredBytes))
    ) {
      await prepareCodexAccountRestartResume({
        ...install,
        sourceHome: location.home,
        transcriptPath,
        // A copy would go stale while the base's own chat continues in its home.
        hardlinkOnly: true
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
