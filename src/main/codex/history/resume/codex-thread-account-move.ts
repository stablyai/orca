import { randomBytes } from 'node:crypto'
import { type FileHandle, open, realpath, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { sameFile } from '../bridges/codex-legacy-session-copy-name-ops'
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
import { codexDatedRolloutRelativePath } from './codex-session-resume-home'

const COMPARE_CHUNK_BYTES = 1024 * 1024

type PlainRolloutRelation = 'same' | 'source-newer' | 'target-newer' | 'diverged'

function sameRuntimePath(left: string, right: string): boolean {
  return normalizeRuntimePathForComparison(left) === normalizeRuntimePathForComparison(right)
}

async function readChunkFully(
  handle: FileHandle,
  buffer: Buffer,
  length: number,
  position: number
): Promise<void> {
  let filled = 0
  while (filled < length) {
    const { bytesRead } = await handle.read(buffer, filled, length - filled, position + filled)
    if (bytesRead === 0) {
      throw new Error('Codex rollout changed while comparing account histories.')
    }
    filled += bytesRead
  }
}

async function comparePlainRollouts(
  sourcePath: string,
  targetPath: string
): Promise<PlainRolloutRelation> {
  const sourceFile = await open(sourcePath, 'r')
  try {
    const targetFile = await open(targetPath, 'r')
    try {
      const [sourceStats, targetStats] = await Promise.all([
        sourceFile.stat({ bigint: true }),
        targetFile.stat({ bigint: true })
      ])
      if (sameFile(sourceStats, targetStats)) {
        return 'same'
      }
      const commonSize = sourceStats.size < targetStats.size ? sourceStats.size : targetStats.size
      const total = Number(commonSize)
      if (total > 0) {
        const chunkSize = Math.min(COMPARE_CHUNK_BYTES, total)
        const sourceChunk = Buffer.allocUnsafe(chunkSize)
        const targetChunk = Buffer.allocUnsafe(chunkSize)
        for (let offset = 0; offset < total; offset += chunkSize) {
          const length = Math.min(chunkSize, total - offset)
          await Promise.all([
            readChunkFully(sourceFile, sourceChunk, length, offset),
            readChunkFully(targetFile, targetChunk, length, offset)
          ])
          if (!sourceChunk.subarray(0, length).equals(targetChunk.subarray(0, length))) {
            return 'diverged'
          }
        }
      }
      if (sourceStats.size === targetStats.size) {
        return 'same'
      }
      return sourceStats.size > targetStats.size ? 'source-newer' : 'target-newer'
    } finally {
      await targetFile.close()
    }
  } finally {
    await sourceFile.close()
  }
}

async function replaceStaleTarget(targetPath: string, install: () => Promise<void>): Promise<void> {
  const backup = join(
    dirname(targetPath),
    `.${basename(targetPath)}.replacing-${randomBytes(4).toString('hex')}`
  )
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
  install: () => Promise<void>
): Promise<void> {
  await ((await lstatIfPresent(targetPath)) ? replaceStaleTarget(targetPath, install) : install())
}

async function installRolloutIntoHome(
  transcriptPath: string,
  targetHome: string,
  replaceExisting = false
): Promise<void> {
  await prepareCodexAccountRestartResume({
    // <home>/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
    sourceHome: resolve(transcriptPath, '../../../../..'),
    transcriptPath,
    targetHome,
    systemCodexHomePath: getSystemCodexHomePath(),
    ...(replaceExisting ? { replaceExisting: true } : {})
  })
}

async function replacePlainTarget(
  inTarget: string,
  transcriptPath: string,
  targetHome: string
): Promise<void> {
  const sourceHome = resolve(transcriptPath, '../../../../..')
  const relativePath = codexDatedRolloutRelativePath(
    join(sourceHome, 'sessions'),
    resolve(transcriptPath)
  )
  await installRolloutIntoHome(transcriptPath, targetHome, true)
  if (relativePath && !sameRuntimePath(inTarget, join(targetHome, 'sessions', relativePath))) {
    await unlink(inTarget).catch(() => undefined)
  }
}

type CodexThreadAccountMoveArgs = {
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
  if (sameRuntimePath(args.fromHome, args.toHome)) {
    return
  }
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
    if (!inSource) {
      return
    }
    const transcriptPath = await realpath(inSource)
    if (inSource.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
      const [targetStats, sourceStats] = await Promise.all([
        stat(inTarget, { bigint: true }),
        stat(transcriptPath, { bigint: true })
      ])
      if (sourceStats.size === 0n || sourceStats.mtimeNs <= targetStats.mtimeNs) {
        return
      }
      const install = () => installRolloutIntoHome(transcriptPath, args.toHome)
      // The plain moves aside first: Codex reads it before a `.zst`, so one left behind would win.
      await replaceStaleTarget(inTarget, () =>
        installReplacingIfPresent(rolloutTwinPath(inTarget), install)
      )
      return
    }
    const targetRealPath = await realpath(inTarget)
    if (sameRuntimePath(transcriptPath, targetRealPath)) {
      return
    }
    const relation = await comparePlainRollouts(transcriptPath, targetRealPath)
    if (relation === 'same' || relation === 'target-newer') {
      return
    }
    if (relation === 'diverged') {
      throw new Error('Codex conversation history in the source and target accounts has diverged.')
    }
    await replacePlainTarget(inTarget, transcriptPath, args.toHome)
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
  const install = () => installRolloutIntoHome(transcriptPath, args.toHome)
  if (inTarget && replaceTargetCompressed) {
    // An older plain twin moves aside first, or Codex would read it before the newer `.zst`.
    await installReplacingIfPresent(rolloutTwinPath(inTarget), () =>
      replaceStaleTarget(inTarget, install)
    )
  } else if (inTarget) {
    // A plain twin the target's `.zst` already outdated would refuse the newer plain its name.
    await installReplacingIfPresent(rolloutTwinPath(inTarget), install)
  } else {
    await install()
  }
}
