import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { findCodexStoreRollout } from '../rollouts/codex-store-rollout'
import { listCodexSessionRolloutFilesIncrementally } from '../rollouts/codex-session-file-listing'
import { parseCodexRolloutThreadId } from '../rollouts/codex-rollout-thread-id'
import { prepareCodexAccountRestartResume } from './codex-legacy-session-resume'
import {
  rolloutTwinPath,
  COMPRESSED_ROLLOUT_SUFFIX
} from '../rollouts/codex-rollout-compressed-twin'
import {
  currentRollout,
  IncompleteHistoryError,
  findCodexRolloutExtension,
  writeCodexRolloutExtensions,
  type RolloutExtension
} from './codex-rollout-extension'

type CodexThreadAccountMoveArgs = {
  threadId: string
  fromHome: string
  toHome: string
  mode?: 'move' | 'return' | 'fill'
  current?: () => boolean
}

async function threadRollouts(
  home: string,
  id: string,
  assertCurrent: () => void,
  target: boolean
) {
  const files = new Map<string, string | null>()
  let scanError: unknown
  const entries = listCodexSessionRolloutFilesIncrementally(
    join(home, 'sessions'),
    { batchSize: 256, yieldMs: 0, includeSymlinks: target },
    (_path, error) => {
      if (!isDefinitiveAbsence(error)) {
        scanError ??= error
      }
    }
  )
  for await (const path of entries) {
    assertCurrent()
    const rollout = parseCodexRolloutThreadId(path)
    if (rollout?.threadId !== id) {
      continue
    }
    const other = files.get(rollout.segmentId)
    if (other === undefined) {
      files.set(rollout.segmentId, path)
    } else if (other && rolloutTwinPath(other) === path) {
      // Codex opens the plain file when both forms exist.
      files.set(rollout.segmentId, path.endsWith(COMPRESSED_ROLLOUT_SUFFIX) ? other : path)
    } else {
      files.set(rollout.segmentId, null)
    }
  }
  return { files, scanError }
}

function warnKept(error: unknown): void {
  console.warn(
    '[codex-account-move] Resuming with existing history:',
    error instanceof Error ? error.message : 'transfer failed'
  )
}

async function extendExistingRollouts(
  sources: Map<string, string | null>,
  targets: Map<string, string | null>,
  home: string,
  id: string,
  mode: 'move' | 'return',
  assertCurrent: () => void
): Promise<void> {
  const extensions: RolloutExtension[] = []
  let conflict: { error: unknown } | undefined
  for (const [segment, target] of targets) {
    assertCurrent()
    try {
      const source = sources.get(segment)
      if (!source || !target) {
        throw new Error('Missing or ambiguous history')
      }
      const current = await currentRollout(source, assertCurrent)
      const item = await findCodexRolloutExtension(current, target, mode, assertCurrent)
      if (item) {
        extensions.push(item)
      }
    } catch (error) {
      assertCurrent()
      if (mode === 'return') {
        // Keep earlier extensions, but never displace an independent branch with later segments.
        conflict = { error }
        break
      }
      warnKept(error)
    }
  }
  await writeCodexRolloutExtensions(extensions, home, id, assertCurrent, (error) => {
    if (mode === 'return' || error instanceof IncompleteHistoryError) {
      throw error
    }
    warnKept(error)
  })
  if (conflict) {
    throw conflict.error
  }
}

export async function moveCodexThreadIntoAccountHome(
  args: CodexThreadAccountMoveArgs
): Promise<void> {
  const { fromHome, toHome, mode } = args
  const id = args.threadId.toLowerCase()
  const assertCurrent = () => {
    if (args.current?.() === false) {
      throw new Error('Launch superseded')
    }
  }
  try {
    assertCurrent()
    if (normalizeRuntimePathForComparison(fromHome) === normalizeRuntimePathForComparison(toHome)) {
      return
    }
    const { files: targets, scanError } = await threadRollouts(toHome, id, assertCurrent, true)
    assertCurrent()
    const sourceScan = await threadRollouts(fromHome, id, assertCurrent, false)
    if (sourceScan.scanError) {
      if (targets.size) {
        return warnKept(sourceScan.scanError)
      }
      throw sourceScan.scanError
    }
    const sources = sourceScan.files
    // An incomplete scan cannot rule out another copy of this segment.
    if (!scanError && mode !== 'fill') {
      await extendExistingRollouts(sources, targets, toHome, id, mode ?? 'move', assertCurrent)
    }
    for (const segment of new Set([id, ...sources.keys()])) {
      assertCurrent()
      if (targets.has(segment)) {
        continue
      }
      const known = sources.get(segment)
      const source =
        known && !known.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
          ? await currentRollout(known, assertCurrent)
          : await findCodexStoreRollout(join(fromHome, 'sessions'), segment, {
              assertCurrent,
              strictErrors: true
            })
      assertCurrent()
      const found = source ?? (await resolveSessionFilePath('codex', segment, { assertCurrent }))
      if (!found) {
        continue
      }
      if (scanError) {
        throw scanError
      }
      assertCurrent()
      const transcriptPath = await realpath(found)
      assertCurrent()
      await prepareCodexAccountRestartResume({
        sourceHome: resolve(transcriptPath, '../../../../..'),
        transcriptPath,
        targetHome: toHome,
        systemCodexHomePath: getSystemCodexHomePath(),
        assertCurrent
      })
    }
  } catch (error) {
    if (args.current?.() === false) {
      return
    }
    if (mode !== 'return' || error instanceof IncompleteHistoryError) {
      throw error
    }
    warnKept(error)
  }
}
