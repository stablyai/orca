import { randomBytes } from 'node:crypto'
import { realpath, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  isRolloutTwinKeptFromStore,
  plainWins,
  rolloutTwinPath
} from '../rollouts/codex-rollout-compressed-twin'
import { findCodexStoreRollout } from '../rollouts/codex-store-rollout'
import { listCodexSessionRolloutFilesIncrementally } from '../rollouts/codex-session-file-listing'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { prepareCodexAccountRestartResume } from './codex-legacy-session-resume'

async function replaceStaleTarget(
  targetPath: string,
  checkNamed: CodexThreadAccountMoveArgs['checkNamed'],
  install: () => Promise<void>
): Promise<void> {
  const backup = join(
    dirname(targetPath),
    `.${basename(targetPath)}.replacing-${randomBytes(4).toString('hex')}`
  )
  if (checkNamed) {
    await checkNamed()
  }
  await rename(targetPath, backup)
  try {
    await install()
  } catch (error) {
    await rename(backup, targetPath).catch(() => undefined)
    throw error
  }
  await unlink(backup).catch(() => undefined)
}

async function installReplacingIfPresent(
  targetPath: string,
  checkNamed: CodexThreadAccountMoveArgs['checkNamed'],
  install: () => Promise<void>
): Promise<void> {
  await ((await lstatIfPresent(targetPath))
    ? replaceStaleTarget(targetPath, checkNamed, install)
    : install())
}

async function installRolloutIntoHome(
  transcriptPath: string,
  { toHome: targetHome, checkNamed }: Pick<CodexThreadAccountMoveArgs, 'toHome' | 'checkNamed'>
): Promise<void> {
  await prepareCodexAccountRestartResume({
    // <home>/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
    sourceHome: resolve(transcriptPath, '../../../../..'),
    transcriptPath,
    checkNamed,
    targetHome,
    systemCodexHomePath: getSystemCodexHomePath()
  })
}

type CodexThreadAccountMoveArgs = {
  checkNamed?: () => Promise<void>
  threadId: string
  /** Where the chat last ran; searched before every other known Codex home. */
  fromHome: string
  toHome: string
}

async function threadRolloutSegmentIds(home: string, threadId: string): Promise<Set<string>> {
  const wanted = threadId.toLowerCase()
  const ids = new Set([wanted])
  const rollouts = listCodexSessionRolloutFilesIncrementally(
    join(home, 'sessions'),
    { batchSize: 256, yieldMs: 0 },
    (_directoryPath, error) => {
      // A partial scan would resume the thread without its later segments.
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
  )
  for await (const filePath of rollouts) {
    const rollout = parseCodexRolloutThreadId(filePath)
    if (rollout?.threadId === wanted) {
      ids.add(rollout.segmentId)
    }
  }
  return ids
}

/** Codex resumes a thread only from a rollout in its own CODEX_HOME, and the background history
 *  bridge may not have linked it yet, so a chat moving accounts brings its rollout along first.
 *  A thread can span several `_<rollout id>` rollouts, each chaining to the last, so all move. */
export async function moveCodexThreadIntoAccountHome(
  args: CodexThreadAccountMoveArgs
): Promise<void> {
  const { threadId, ...homes } = args
  for (const rolloutId of await threadRolloutSegmentIds(homes.fromHome, threadId)) {
    await moveCodexRolloutIntoAccountHome({ ...homes, rolloutId })
  }
}

async function moveCodexRolloutIntoAccountHome(
  args: Omit<CodexThreadAccountMoveArgs, 'threadId'> & { rolloutId: string }
): Promise<void> {
  const inTarget = await resolveSessionFilePath('codex', args.rolloutId, {
    codexSessionsDirs: [join(args.toHome, 'sessions')],
    strictErrors: true,
    includeCompressedCodex: true
  })
  const inSource = await findCodexStoreRollout(join(args.fromHome, 'sessions'), args.rolloutId)
  const targetCompressed = inTarget?.endsWith(COMPRESSED_ROLLOUT_SUFFIX) ?? false

  if (inTarget && !targetCompressed) {
    // Plain rollout in target: only replace when source holds a strictly newer non-empty `.zst`.
    if (!inSource?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
      return
    }
    const transcriptPath = await realpath(inSource)
    const [targetStats, sourceStats] = await Promise.all([
      stat(inTarget, { bigint: true }),
      stat(transcriptPath, { bigint: true })
    ])
    if (sourceStats.size === 0n || sourceStats.mtimeNs <= targetStats.mtimeNs) {
      return
    }
    const install = () => installRolloutIntoHome(transcriptPath, args)
    // The plain moves aside first: Codex reads it before a `.zst`, so one left behind would win.
    await replaceStaleTarget(inTarget, args.checkNamed, () =>
      installReplacingIfPresent(rolloutTwinPath(inTarget), args.checkNamed, install)
    )
    return
  }

  let found: string | null = inSource
  let replaceTargetCompressed = false
  if (inTarget && targetCompressed && inSource?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    const plainFallback = await resolveSessionFilePath('codex', args.rolloutId)
    const [targetStats, sourceStats, plainStats] = await Promise.all([
      stat(inTarget, { bigint: true }),
      stat(inSource, { bigint: true }),
      plainFallback ? stat(plainFallback, { bigint: true }).catch(() => null) : null
    ])
    if (
      plainFallback &&
      plainStats &&
      plainStats.mtimeNs >= sourceStats.mtimeNs &&
      plainWins(plainStats, targetStats)
    ) {
      found = plainFallback
    } else if (
      sourceStats.size > 0n &&
      (targetStats.size === 0n || sourceStats.mtimeNs > targetStats.mtimeNs)
    ) {
      replaceTargetCompressed = true
    } else {
      return
    }
  } else {
    found = inSource ?? (await resolveSessionFilePath('codex', args.rolloutId))
  }
  if (!found) {
    // Never saved; Codex's own resume refusal decides what happens next.
    return
  }
  // A bridged symlink names its source; the file itself is what gets linked or copied.
  const transcriptPath = await realpath(found)
  // Codex reads a plain rollout first, so one joins a compressed target only with newer turns.
  if (
    inTarget &&
    !replaceTargetCompressed &&
    (await isRolloutTwinKeptFromStore(transcriptPath, rolloutTwinPath(inTarget)))
  ) {
    return
  }
  const install = () => installRolloutIntoHome(transcriptPath, args)
  if (inTarget && replaceTargetCompressed) {
    // An older plain twin moves aside first, or Codex would read it before the newer `.zst`.
    await installReplacingIfPresent(rolloutTwinPath(inTarget), args.checkNamed, () =>
      replaceStaleTarget(inTarget, args.checkNamed, install)
    )
  } else if (inTarget) {
    // A plain twin the target's `.zst` already outdated would refuse the newer plain its name.
    await installReplacingIfPresent(rolloutTwinPath(inTarget), args.checkNamed, install)
  } else {
    await install()
  }
}
