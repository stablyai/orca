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
import { codexRolloutsMatch, prepareCodexAccountRestartResume } from './codex-legacy-session-resume'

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
  fromHome: string
  lastHome?: string | null
  checkNamed?: () => Promise<void>
  toHome: string
}

async function threadRollouts(home: string, threadId: string): Promise<Map<string, string>> {
  const paths = new Map<string, string>()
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
    if (rollout?.threadId === threadId) {
      if (!paths.has(rollout.segmentId) || !filePath.endsWith(COMPRESSED_ROLLOUT_SUFFIX)) {
        paths.set(rollout.segmentId, filePath)
      }
    }
  }
  return paths
}

/** Codex resumes a thread only from a rollout in its own CODEX_HOME, and the background history
 *  bridge may not have linked it yet, so a chat moving accounts brings its rollout along first.
 *  A thread can span several `_<rollout id>` rollouts, each chaining to the last, so all move. */
export async function moveCodexThreadIntoAccountHome(
  args: CodexThreadAccountMoveArgs
): Promise<void> {
  const { threadId, lastHome, ...homes } = args
  const first = threadId.toLowerCase()
  if (
    lastHome &&
    lastHome !== homes.fromHome &&
    lastHome !== homes.toHome &&
    (await addLastAccountRollouts(first, lastHome, homes))
  ) {
    return
  }
  const paths = await threadRollouts(homes.fromHome, first)
  for (const rolloutId of new Set([first, ...paths.keys()])) {
    await moveCodexRolloutIntoAccountHome({ ...homes, rolloutId })
  }
}

async function newestMtime(rollouts: Map<string, string>): Promise<bigint> {
  let newest = 0n
  for (const path of rollouts.values()) {
    const { mtimeNs } = await stat(path, { bigint: true })
    newest = mtimeNs > newest ? mtimeNs : newest
  }
  return newest
}

async function addLastAccountRollouts(
  first: string,
  lastHome: string,
  { fromHome, toHome, checkNamed }: Omit<CodexThreadAccountMoveArgs, 'threadId'>
): Promise<boolean> {
  let installedFirst = false
  // A refused account must never trigger a retry from the original home.
  let refused = false
  const verify =
    checkNamed &&
    (async () => {
      refused = true
      await checkNamed()
      refused = false
    })
  try {
    const [source, target, original] = await Promise.all([
      threadRollouts(lastHome, first),
      threadRollouts(toHome, first),
      threadRollouts(fromHome, first)
    ])
    const base = source.get(first)
    // The last account may never have run a turn since the original account did.
    if (!base || (await newestMtime(original)) > (await newestMtime(source))) {
      return false
    }
    if (target.size) {
      // Codex rejects a rewind chained to a different first file.
      const existing = target.get(first)
      if (!existing || !(await codexRolloutsMatch(base, existing))) {
        return false
      }
      if ([...source.keys()].some((id) => !target.has(id))) {
        for (const [id, path] of target) {
          const other = source.get(id)
          if (id !== first && other && !(await codexRolloutsMatch(other, path))) {
            return false
          }
        }
      }
    } else {
      await installRolloutIntoHome(await realpath(base), toHome, verify)
      installedFirst = true
    }
    for (const [id, path] of source) {
      if (id !== first && !target.has(id)) {
        await installRolloutIntoHome(await realpath(path), toHome, verify)
      }
    }
    return true
  } catch (error) {
    if (refused) {
      throw error
    }
    console.warn(
      '[codex-session-bridge] Could not read chat files from the last Codex account:',
      error
    )
    // Never mix in the original account's branch after installing a new first file.
    return installedFirst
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
    const install = () => installRolloutIntoHome(transcriptPath, args.toHome, args.checkNamed)
    if (args.checkNamed) {
      await args.checkNamed()
    }
    // The plain moves aside first: Codex reads it before a `.zst`, so one left behind would win.
    await replaceStaleTarget(inTarget, () =>
      installReplacingIfPresent(rolloutTwinPath(inTarget), install)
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
  const install = () => installRolloutIntoHome(transcriptPath, args.toHome, args.checkNamed)
  if (inTarget && args.checkNamed) {
    await args.checkNamed()
  }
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
