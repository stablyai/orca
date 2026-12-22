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
import { extendCodexRollout } from './codex-rollout-extension'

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
        if (!target) {
          throw error
        }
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
    const duplicate = files.has(rollout.segmentId)
    files.set(rollout.segmentId, duplicate ? null : path)
  }
  return { files, scanError }
}

function warnKept(error: unknown): void {
  console.warn(
    '[codex-account-move] Resuming with existing history:',
    error instanceof Error ? error.message : 'transfer failed'
  )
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
    const { files: sources } = await threadRollouts(fromHome, id, assertCurrent, false)
    for (const [segment, target] of targets) {
      assertCurrent()
      // An incomplete scan cannot rule out another copy of this segment.
      if (scanError || mode === 'fill') {
        continue
      }
      try {
        const source = sources.get(segment)
        if (!source || !target) {
          throw new Error('Missing or ambiguous history')
        }
        await extendCodexRollout(source, target, toHome, id, assertCurrent)
      } catch (error) {
        assertCurrent()
        // On return, a newer segment could displace the first account's independent branch.
        if (mode === 'return') {
          throw error
        }
        warnKept(error)
      }
    }
    for (const segment of new Set([id, ...sources.keys()])) {
      assertCurrent()
      if (targets.has(segment)) {
        continue
      }
      const source = await findCodexStoreRollout(join(fromHome, 'sessions'), segment, {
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
    if (mode !== 'return') {
      throw error
    }
    warnKept(error)
  }
}
