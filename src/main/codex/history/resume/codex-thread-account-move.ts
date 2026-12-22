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
  fillOnly?: boolean
  current?: () => boolean
}

async function threadRollouts(
  home: string,
  id: string,
  assertCurrent: () => void,
  target: boolean
) {
  const files = new Map<string, string | null>()
  const entries = listCodexSessionRolloutFilesIncrementally(
    join(home, 'sessions'),
    { batchSize: 256, yieldMs: 0, includeSymlinks: target },
    (_path, error) => {
      if (!isDefinitiveAbsence(error)) {
        throw error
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
    if (target && duplicate) {
      throw new Error('Multiple target copies')
    }
    files.set(rollout.segmentId, duplicate ? null : path)
  }
  return files
}

/** Resume remains Codex's decision when the selected account cannot be safely updated. */
export async function moveCodexThreadIntoAccountHome(
  args: CodexThreadAccountMoveArgs
): Promise<void> {
  const { fromHome, toHome, fillOnly } = args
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
    const targets = await threadRollouts(toHome, id, assertCurrent, true)
    if (fillOnly && targets.size) {
      throw new Error('Account already has history')
    }
    const sources = await threadRollouts(fromHome, id, assertCurrent, false)
    for (const segment of new Set([id, ...sources.keys()])) {
      assertCurrent()
      const target = targets.get(segment)
      if (target) {
        const source = sources.get(segment)
        if (!source) {
          throw new Error('Last account history unavailable')
        }
        await extendCodexRollout(source, target, toHome, id, assertCurrent)
        continue
      }
      const source = await findCodexStoreRollout(join(fromHome, 'sessions'), segment, {
        assertCurrent,
        strictErrors: true
      })
      const found = source ?? (await resolveSessionFilePath('codex', segment, { assertCurrent }))
      if (!found) {
        if (!sources.size) {
          throw new Error('No active history found')
        }
        continue
      }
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
    console.warn(
      '[codex-account-move] Resuming with existing history:',
      error instanceof Error ? error.message : 'transfer failed'
    )
  }
}
