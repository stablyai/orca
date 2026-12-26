import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import {
  WSL_MOVE_CUTOVER_PHASES,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { removeTempDirs } from '../../../../shared/testing/remove-temp-dirs.test-support'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { writeWslMoveCutover } from '../cutover-recovery/wsl-move-cutover-journal'
import { claimWslMoveRun, releaseWslMoveRun } from '../orchestration/wsl-move-running-moves'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import { readUnsettledWslMove, settleWslMoveOnly } from './wsl-move-driver-settle'

let userDataPath = ''
let cutover: WslMoveCutover

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-settle-'))
  for (const phase of WSL_MOVE_CUTOVER_PHASES) {
    cutover = wslMoveCutoverFixture('move-1', phase)
    writeWslMoveCutover(userDataPath, cutover)
    if (phase === 'blobs-transferred') {
      break
    }
  }
})
afterEach(async () => await removeTempDirs([userDataPath]))

/** Only a host's catalog: planning, exporting or finishing on this desktop would throw. */
function hostHolding(state: 'absent' | 'committed'): WslMoveDriverDeps {
  const answer = async () => ({
    state,
    migrationId: cutover.migrationId,
    manifestSha256: cutover.manifestSha256,
    receipt: { migrationId: cutover.migrationId, manifestSha256: cutover.manifestSha256 }
  })
  const deps = {
    userDataPath,
    now: () => new Date(0),
    connectHost: vi.fn(async () => ({
      environmentId: 'wsl:Ubuntu',
      name: 'Ubuntu',
      capabilities: [ORCAD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY],
      catalog: { readState: answer, abort: answer, commit: answer }
    }))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling reads only these.
  return deps as unknown as WslMoveDriverDeps
}

it('puts a move back to zero when its host never committed it', async () => {
  expect(readUnsettledWslMove(userDataPath, 'Ubuntu')).toBe('in-doubt')
  expect(await settleWslMoveOnly(hostHolding('absent'), 'Ubuntu')).toBeNull()
  expect(readUnsettledWslMove(userDataPath, 'Ubuntu')).toBeNull()
})

it('leaves a committed move for the next start to finish', async () => {
  expect(await settleWslMoveOnly(hostHolding('committed'), 'Ubuntu')).toEqual({
    outcome: 'refused',
    code: 'wsl_move_finished_earlier_move',
    detail: 'finish-pending'
  })
  expect(readUnsettledWslMove(userDataPath, 'Ubuntu')).toBe('finish-pending')
})

it('never touches the host or the journal beside a running move', async () => {
  const running = claimWslMoveRun('Ubuntu')
  const deps = hostHolding('absent')
  try {
    expect(await settleWslMoveOnly(deps, 'Ubuntu')).toMatchObject({
      outcome: 'refused',
      code: 'wsl_move_already_running'
    })
  } finally {
    releaseWslMoveRun('Ubuntu', running!)
  }
  expect(deps.connectHost).not.toHaveBeenCalled()
  expect(readUnsettledWslMove(userDataPath, 'Ubuntu')).toBe('in-doubt')
})
