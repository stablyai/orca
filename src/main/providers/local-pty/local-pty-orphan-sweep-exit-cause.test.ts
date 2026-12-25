import type * as pty from 'node-pty'
import { afterEach, expect, it, vi } from 'vitest'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { activateLocalPtySession } from './local-pty-session-activation'
import { clearPtyState, getLoadGeneration, resetLoadGeneration } from './local-pty-provider-state'
import { killOrphanedLocalPtys, shutdownLocalPty } from './local-pty-termination'

vi.mock('../../windows/windows-pty-job', () => ({ terminatePtyJob: vi.fn() }))
vi.mock('../../pty/process-retirement/pty-descendant-termination', () => ({
  killWithDescendantSweep: vi.fn(async (_pid, killRoot: () => void) => killRoot())
}))

const ID = 'local-orphan'
let cause: TerminalExitCause | undefined

afterEach(() => {
  clearPtyState(ID)
  resetLoadGeneration()
  cause = undefined
})

/** A tracked session whose child ends with `exit(code)`. */
function startSession(): (exitCode: number) => void {
  let exit: ((event: { exitCode: number }) => void) | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activation and termination use only these members.
  const proc = {
    pid: 4242,
    process: 'sh',
    kill: vi.fn(),
    write: vi.fn(),
    onData: () => ({ dispose: () => {} }),
    onExit: (listener: (event: { exitCode: number }) => void) => {
      exit = listener
      return { dispose: () => {} }
    }
  } as unknown as pty.IPty
  activateLocalPtySession({
    id: ID,
    incarnationId: 'incarnation',
    spawn: { cols: 80, rows: 24 },
    getOptions: () => ({
      onExit: (_id, _code, _incarnation, observed) => {
        cause = observed
      }
    }),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: activation reads only these plan fields without a startup command.
    plan: { cwd: '/w', shellPath: '/bin/sh' } as never,
    env: {},
    proc,
    reportsChildExitStatus: true,
    spawnedWslDistro: null
  })
  return (exitCode) => exit?.({ exitCode })
}

it('does not call a reload orphan sweep a close someone asked for', async () => {
  const exit = startSession()

  expect(killOrphanedLocalPtys(getLoadGeneration() + 1, () => true)).toEqual([{ id: ID }])
  await Promise.resolve()
  exit(1)

  expect(cause).toEqual({ kind: 'exited', exitCode: 1 })
})

it('keeps a requested shutdown a close someone asked for', async () => {
  const exit = startSession()

  const shutdown = shutdownLocalPty(ID, { immediate: true })
  await Promise.resolve()
  exit(1)
  await shutdown

  expect(cause).toEqual({ kind: 'operator_close' })
})
