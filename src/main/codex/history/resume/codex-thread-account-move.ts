import { randomBytes } from 'node:crypto'
import { link, lstat, realpath, rename, stat, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { lstatIfPresent } from '../../../filesystem/merged-directory-link'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  isRolloutTwinKeptFromStore,
  plainWins,
  rolloutTwinPath
} from '../rollouts/codex-rollout-compressed-twin'
import { sameFile } from '../bridges/codex-legacy-session-copy-name-ops'
import { sourceStartsWithCopy } from '../bridges/codex-legacy-session-copy-prefix'
import { findCodexStoreRollout } from '../rollouts/codex-store-rollout'
import { prepareCodexAccountRestartResume } from './codex-legacy-session-resume'

async function replaceStaleTarget(
  targetPath: string,
  install: (backup: string) => Promise<void>
): Promise<void> {
  const backup = join(
    dirname(targetPath),
    `.${basename(targetPath)}.replacing-${randomBytes(4).toString('hex')}`
  )
  await rename(targetPath, backup)
  try {
    await install(backup)
  } catch (error) {
    // A writer may have reclaimed the name. Never rename over its work.
    await link(backup, targetPath)
      .then(() => unlink(backup))
      .catch(() => undefined)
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
  isolatedCopy?: boolean
): Promise<void> {
  await prepareCodexAccountRestartResume({
    // <home>/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
    sourceHome: resolve(transcriptPath, '../../../../..'),
    transcriptPath,
    targetHome,
    isolatedCopy,
    systemCodexHomePath: getSystemCodexHomePath()
  })
}

async function reconcilePinnedCopy(target: string, source: string, home: string): Promise<void> {
  const [copy, original] = await Promise.all([
    lstat(target, { bigint: true }),
    stat(source, { bigint: true })
  ])
  if (sameFile(copy, original)) {
    return
  }
  if (!copy.isFile() || !(await sourceStartsWithCopy(target, source, copy))) {
    throw new Error('Codex conversation histories differ. Both versions have been kept.')
  }
  const unchanged = async (path: string, expected: typeof copy) => {
    const current = await lstat(path, { bigint: true })
    if (
      !sameFile(current, expected) ||
      current.size !== expected.size ||
      current.mtimeNs !== expected.mtimeNs
    ) {
      throw new Error('Codex conversation history changed during recovery. Try again.')
    }
  }
  await unchanged(source, original)
  if (copy.size === original.size) {
    return unchanged(target, copy)
  }
  await replaceStaleTarget(target, async (backup) => {
    await unchanged(backup, copy)
    await installRolloutIntoHome(source, home, true)
    await unchanged(backup, copy)
    await unchanged(source, original)
  })
}

/** Codex resumes a thread only from a rollout in its own CODEX_HOME, and the background history
 *  bridge may not have linked it yet, so a chat moving accounts brings its rollout along first. */
export async function moveCodexThreadIntoAccountHome(args: {
  threadId: string
  /** Where the chat last ran; searched before every other known Codex home. */
  fromHome: string
  toHome: string
  pinned?: boolean
}): Promise<void> {
  const inTarget = await resolveSessionFilePath('codex', args.threadId, {
    codexSessionsDirs: [join(args.toHome, 'sessions')],
    strictErrors: true,
    includeCompressedCodex: true
  })
  const samePin = args.pinned && args.fromHome === args.toHome
  if (samePin && inTarget) {
    return
  }
  const inSource = samePin
    ? null
    : await findCodexStoreRollout(join(args.fromHome, 'sessions'), args.threadId, {
        strictErrors: args.pinned
      })
  if (args.pinned && !inSource && !inTarget) {
    // Unsharing leaves saved threads in the system store. Copy only this thread so future turns stay private.
    const stored = await resolveSessionFilePath('codex', args.threadId, {
      codexSessionsDirs: [join(getSystemCodexHomePath(), 'sessions')],
      strictErrors: true,
      includeCompressedCodex: true
    })
    if (stored) {
      await installRolloutIntoHome(await realpath(stored), args.toHome, true)
    }
    return
  }
  const targetCompressed = inTarget?.endsWith(COMPRESSED_ROLLOUT_SUFFIX) ?? false

  if (inTarget && !targetCompressed) {
    if (args.pinned && inSource && !inSource.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
      await reconcilePinnedCopy(inTarget, await realpath(inSource), args.toHome)
      return
    }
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
    const install = () => installRolloutIntoHome(transcriptPath, args.toHome, args.pinned)
    // The plain moves aside first: Codex reads it before a `.zst`, so one left behind would win.
    await replaceStaleTarget(inTarget, () =>
      installReplacingIfPresent(rolloutTwinPath(inTarget), install)
    )
    return
  }

  let found: string | null = inSource
  let replaceTargetCompressed = false
  if (inTarget && targetCompressed && inSource?.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
    const plainFallback = await resolveSessionFilePath('codex', args.threadId)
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
    found = inSource ?? (await resolveSessionFilePath('codex', args.threadId))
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
  const install = () => installRolloutIntoHome(transcriptPath, args.toHome, args.pinned)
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
