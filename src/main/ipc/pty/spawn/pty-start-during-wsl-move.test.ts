// A terminal start that meets a WSL move waits for the move's end and is never lost: it opens in the
// old place once the move is undone, and never there once the move committed.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslMoveCutoverPhase } from '#shared/wsl-move/wsl-move-cutover'
import { wslMoveCutoverFixture } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { removeUncommittedWslMoveCutover } from '../../../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  claimWslMoveRun,
  releaseWslMoveRun,
  type RunningWslMove
} from '../../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves'
import { loadWslMoveFence } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import {
  assertWorkspaceAcceptsNewPty,
  type PtyStartAdmission
} from '../../../pty/host-env/spawn-cwd'
import { SessionNotFoundError } from '../../../daemon/protocol/daemon-errors'
import { WslBridgeOfflineError } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { runPtySpawn } from './spawn-operation'

const WORKTREE = 'repo-1::/home/dev/repo-1'
const realProvider = getLocalPtyProvider()
const spawn = vi.fn(async (_options: PtySpawnOptions) => ({ id: 'pty-new' }))
let userDataPath: string
let run: RunningWslMove

function moveReaches(phase: WslMoveCutoverPhase): void {
  seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('move-1', phase))
}

function undoMove(): void {
  removeUncommittedWslMoveCutover(userDataPath, 'move-1')
  releaseWslMoveRun('Ubuntu', run)
}

/** `whilePreparing` runs between the start's first check and its shell. */
function startTerminal(
  whilePreparing: () => void = () => {},
  admit: () => ReturnType<typeof assertWorkspaceAcceptsNewPty> = () =>
    assertWorkspaceAcceptsNewPty(undefined, WORKTREE),
  place: { worktreeId?: string; cwd?: string } = { worktreeId: WORKTREE }
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a plain start reads only these.
  const deps = {
    getLocalPtyStartupPromise: () => undefined,
    resolvePtySpawnStartupCwd: () => '/',
    trustedTerminalHandleEnv: new Set()
  } as unknown as PtyRuntimeControllerDeps
  const state = createRuntimePtySpawnState(deps, { cols: 80, rows: 24, ...place })
  let prepared = false
  return runPtySpawn({
    state,
    prepare: async () => {
      state.startAdmission = (await admit()) ?? undefined
      if (!prepared) {
        prepared = true
        whilePreparing()
      }
    },
    facts: () => ({ sessionId: undefined, paneKey: null }),
    commit: async () => ({ kind: 'committed', result: state.result })
  })
}

const turns = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'pty-start-move-'))
  loadWslMoveFence(userDataPath)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only `spawn` is reached.
  setLocalPtyProvider({ spawn } as unknown as IPtyProvider)
  run = claimWslMoveRun('Ubuntu')!
  run.workspaceKeys = new Set([WORKTREE])
})
afterEach(() => {
  releaseWslMoveRun('Ubuntu', run)
  loadWslMoveFence(mkdtempSync(join(tmpdir(), 'pty-start-move-empty-')))
  setLocalPtyProvider(realProvider)
  rmSync(userDataPath, { recursive: true, force: true })
  spawn.mockClear()
})

describe.each([
  ['after its first check', (start: () => void) => startTerminal(start), 'source-fenced'],
  [
    'just before the commit',
    (start: () => void) => {
      start()
      return startTerminal()
    },
    'blobs-transferred'
  ]
] as const)('a start the move takes %s', (_when, begin, phase) => {
  it('opens in the old place once the move is undone', async () => {
    const started = begin(() => moveReaches(phase))
    await turns()
    expect(spawn).not.toHaveBeenCalled()
    undoMove()
    expect((await started).result.id).toBe('pty-new')
  })

  it('never opens in the old place once the move committed, and holds until its windows reload', async () => {
    let settled = false
    const started = begin(() => moveReaches(phase)).finally(() => (settled = true))
    started.catch(() => {})
    await turns()
    moveReaches('destination-committed')
    await turns()
    expect(settled).toBe(false)
    releaseWslMoveRun('Ubuntu', run)
    await expect(started).rejects.toThrow(
      'This project now runs on its Ubuntu WSL host. Open it from that host instead.'
    )
    expect(spawn).not.toHaveBeenCalled()
  })
})

it('holds a terminal that has only a folder inside the project the move takes', async () => {
  const cwd = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo-1\\src'
  const started = startTerminal(
    () => moveReaches('source-fenced'),
    () => assertWorkspaceAcceptsNewPty(undefined, undefined, undefined, cwd),
    { cwd }
  )
  await turns()
  expect(spawn).not.toHaveBeenCalled()
  undoMove()
  expect((await started).result.id).toBe('pty-new')
})

it('reattaches a live session at once while the move runs', async () => {
  let looks = 0
  const started = startTerminal(
    () => moveReaches('source-fenced'),
    async (): Promise<PtyStartAdmission> => {
      looks += 1
      if (looks > 1) {
        throw new Error('asked again, which would loop for ever')
      }
      return 'live-session'
    }
  )
  expect((await started).result.id).toBe('pty-new')
})

it('opens no new shell when an offline project’s session ends after the check', async () => {
  spawn.mockImplementationOnce(async ({ attachOnly }) => {
    if (attachOnly) {
      throw new SessionNotFoundError('ended')
    }
    return { id: 'pty-new' }
  })
  const elseRefuse = new WslBridgeOfflineError('Ubuntu')
  await expect(startTerminal(undefined, async () => ({ elseRefuse }))).rejects.toBe(elseRefuse)
  expect(spawn).toHaveBeenCalledOnce()
})

it('refuses at once a start held by a move no run here will end', async () => {
  releaseWslMoveRun('Ubuntu', run)
  moveReaches('source-fenced')
  await expect(startTerminal()).rejects.toMatchObject({ code: 'wsl_move_in_progress' })
})
