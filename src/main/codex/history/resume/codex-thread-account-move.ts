import { randomBytes } from 'node:crypto'
import { realpath, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { startSpan } from '../../../observability/tracer'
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
import { installCodexHistoryBases } from './codex-rollout-history-bases'

async function replaceStaleTarget(targetPath: string, install: () => Promise<void>): Promise<void> {
  const backupSuffix = `.replacing-${randomBytes(4).toString('hex')}`
  const backup = join(dirname(targetPath), `.${basename(targetPath)}${backupSuffix}`)
  await rename(targetPath, backup)
  try {
    await install()
  } catch (error) {
    await rename(backup, targetPath).catch((restoreError: unknown) => {
      // Without the file's own name, which a person can have chosen.
      startSpan('codex.threadMove.restore', { attributes: { keptAs: backupSuffix } }).fail(
        errnoCodeOrUnknown(restoreError)
      )
    })
    throw error
  }
  await unlink(backup).catch(() => undefined)
}

async function installReplacingIfPresent(
  targetPath: string,
  install: () => Promise<void>
): Promise<void> {
  await ((await lstatIfPresent(targetPath)) ? replaceStaleTarget(targetPath, install) : install())
}

async function installRolloutIntoHome(
  transcriptPath: string,
  targetHome: string,
  checkNamed?: () => Promise<void>
): Promise<void> {
  await prepareCodexAccountRestartResume({
    // <home>/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
    sourceHome: resolve(transcriptPath, '../../../../..'),
    transcriptPath,
    targetHome,
    checkNamed,
    systemCodexHomePath: getSystemCodexHomePath()
  })
}

type CodexThreadAccountMoveArgs = {
  threadId: string
  /** Where the chat last ran; searched before every other known Codex home. */
  fromHome: string
  checkNamed?: () => Promise<void>
  toHome: string
}

async function threadRolloutSegments(
  home: string,
  threadId: string
): Promise<{ ids: Set<string>; paths: string[] }> {
  const wanted = threadId.toLowerCase()
  const ids = new Set([wanted])
  const paths: string[] = []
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
      paths.push(filePath)
    }
  }
  return { ids, paths }
}

/** Codex resumes a thread only from a rollout in its own CODEX_HOME, and the background history
 *  bridge may not have linked it yet, so a chat moving accounts brings its rollout along first.
 *  A thread can span several `_<rollout id>` rollouts, each chaining to the last, so all move,
 *  after the other threads' rollouts they continue from. */
export async function moveCodexThreadIntoAccountHome(
  args: CodexThreadAccountMoveArgs
): Promise<void> {
  const { threadId, ...homes } = args
  const segments = await threadRolloutSegments(homes.fromHome, threadId)
  await installCodexHistoryBases({
    rolloutPaths: segments.paths,
    sourceHome: homes.fromHome,
    targetHome: homes.toHome,
    checkNamed: homes.checkNamed,
    systemCodexHomePath: getSystemCodexHomePath()
  })
  for (const rolloutId of segments.ids) {
    await moveCodexRolloutIntoAccountHome({ ...homes, rolloutId })
  }
}

type RolloutMoveArgs = Omit<CodexThreadAccountMoveArgs, 'threadId'> & { rolloutId: string }

/** A plain rollout already in the target gives way only to a strictly newer non-empty `.zst`. */
async function replaceOutdatedPlain(
  args: RolloutMoveArgs,
  inTarget: string,
  inSource: string | null
): Promise<void> {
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
  const install = () => installRolloutIntoHome(transcriptPath, args.toHome, args.checkNamed)
  if (args.checkNamed) {
    await args.checkNamed()
  }
  // The plain moves aside first: Codex reads it before a `.zst`, so one left behind would win.
  await replaceStaleTarget(inTarget, () =>
    installReplacingIfPresent(rolloutTwinPath(inTarget), install)
  )
}

type MovableRollout = { path: string; replacesTarget: boolean }

/** Both homes hold a `.zst`: takes the newest turns, or null when the target already has them. */
async function chooseOverCompressedTarget(
  rolloutId: string,
  inTarget: string,
  inSource: string
): Promise<MovableRollout | null> {
  const plainFallback = await resolveSessionFilePath('codex', rolloutId)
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
    return { path: plainFallback, replacesTarget: false }
  }
  const sourceIsNewer =
    sourceStats.size > 0n && (targetStats.size === 0n || sourceStats.mtimeNs > targetStats.mtimeNs)
  return sourceIsNewer ? { path: inSource, replacesTarget: true } : null
}

/** Null when nothing was ever saved; Codex's own resume refusal decides what happens next. */
async function findRolloutAnywhere(
  rolloutId: string,
  inSource: string | null
): Promise<MovableRollout | null> {
  const path = inSource ?? (await resolveSessionFilePath('codex', rolloutId))
  return path ? { path, replacesTarget: false } : null
}

async function moveCodexRolloutIntoAccountHome(args: RolloutMoveArgs): Promise<void> {
  const inTarget = await resolveSessionFilePath('codex', args.rolloutId, {
    codexSessionsDirs: [join(args.toHome, 'sessions')],
    strictErrors: true,
    includeCompressedCodex: true
  })
  const inSource = await findCodexStoreRollout(join(args.fromHome, 'sessions'), args.rolloutId)
  if (inTarget && !inTarget.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    await replaceOutdatedPlain(args, inTarget, inSource)
    return
  }

  const found = await (inTarget && inSource?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
    ? chooseOverCompressedTarget(args.rolloutId, inTarget, inSource)
    : findRolloutAnywhere(args.rolloutId, inSource))
  if (!found) {
    return
  }
  // A bridged symlink names its source; the file itself is what gets linked or copied.
  const transcriptPath = await realpath(found.path)
  const install = () => installRolloutIntoHome(transcriptPath, args.toHome, args.checkNamed)
  if (!inTarget) {
    await install()
    return
  }
  // Codex reads a plain rollout first, so one joins a compressed target only with newer turns.
  if (
    !found.replacesTarget &&
    (await isRolloutTwinKeptFromStore(transcriptPath, rolloutTwinPath(inTarget)))
  ) {
    return
  }
  if (args.checkNamed) {
    await args.checkNamed()
  }
  // An older plain twin moves aside first, or Codex would read it before a newer `.zst`, and it
  // would refuse a newer plain its name.
  await installReplacingIfPresent(
    rolloutTwinPath(inTarget),
    found.replacesTarget ? () => replaceStaleTarget(inTarget, install) : install
  )
}
