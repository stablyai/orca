import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PANE_NOT_LIVE_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from './spawn-types'
import { attachPaneView } from './attach-pane'

const spawned = vi.hoisted(() => {
  const state: { calls: PtySpawnIpcArgs[]; next: unknown } = { calls: [], next: null }
  return state
})
vi.mock('./spawn-run', () => ({
  runPtyIpcSpawn: async (_deps: unknown, args: PtySpawnIpcArgs) => {
    spawned.calls.push(args)
    if (spawned.next instanceof Error) {
      throw spawned.next
    }
    return { id: args.sessionId }
  }
}))

const pane = { worktreeId: 'wt', tabId: 'tab', leafId: '11111111-1111-4111-8111-111111111111' }
const request = { ...pane, cols: 80, rows: 24, initiallyHidden: true }

type Settled = Awaited<ReturnType<OrcaRuntimeService['settledPaneForAttach']>>
type Found = Omit<Settled, 'resumable'> & { resumable?: boolean }

function depsFor(found: Found, live = true, currentExitCode?: number): PtySpawnIpcDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the attach reads only these members.
  return {
    getLocalPtyStartupPromise: () => undefined,
    runtime: {
      settledPaneForAttach: async (): Promise<Settled> => ({ resumable: false, ...found }),
      isAttachedTerminalLive: () => live,
      paneExitCodeForAttach: () => currentExitCode
    }
  } as unknown as PtySpawnIpcDeps
}

describe('attachPaneView', () => {
  beforeEach(() => {
    spawned.calls.length = 0
    spawned.next = null
  })

  it('attaches only, to the terminal main bound, and answers every miss with a state', async () => {
    const live = depsFor({ ptyId: 'pty-1', consumed: true, start: null })
    await expect(attachPaneView(live, request)).resolves.toEqual({
      state: 'attached',
      terminal: { id: 'pty-1' }
    })
    expect(spawned.calls).toEqual([
      expect.objectContaining({ sessionId: 'pty-1', attachOnlyView: true })
    ])
    expect(spawned.calls[0]).not.toHaveProperty('command')

    // It exited while the view registered.
    await expect(
      attachPaneView(depsFor({ ptyId: 'pty-1', consumed: true, start: null }, false), request)
    ).resolves.toEqual({ state: 'exited' })

    const misses: [Found, unknown][] = [
      [{ ptyId: null, consumed: false, start: null }, { state: 'unknown' }],
      [{ ptyId: undefined, consumed: false, start: null }, { state: 'unstarted' }],
      [{ ptyId: undefined, consumed: true, start: null }, { state: 'exited' }],
      [
        { ptyId: undefined, consumed: true, start: { status: 'failed', reason: 'spawn ENOENT' } },
        { state: 'failed', reason: 'spawn ENOENT' }
      ],
      [{ ptyId: undefined, consumed: false, start: { status: 'sleeping' } }, { state: 'sleeping' }],
      // A slept pane: its terminal stopped and its sleep record kept, it wakes on view.
      [{ ptyId: undefined, consumed: false, resumable: true, start: null }, { state: 'sleeping' }]
    ]
    for (const [found, reply] of misses) {
      await expect(attachPaneView(depsFor(found), request)).resolves.toEqual(reply)
    }
  })

  it('answers a close or another owner winning the race as a state, never an error', async () => {
    const bound = depsFor({ ptyId: 'pty-1', consumed: true, start: null, exitCode: 1 })
    spawned.next = new Error(PANE_NOT_LIVE_ERROR)
    await expect(attachPaneView(bound, request)).resolves.toEqual({ state: 'exited', exitCode: 1 })

    // Exited while the view registered: current exit facts win over the earlier settle.
    spawned.next = null
    const raced = depsFor({ ptyId: 'pty-1', consumed: true, start: null }, false, 2)
    await expect(attachPaneView(raced, request)).resolves.toEqual({ state: 'exited', exitCode: 2 })

    // Unknown at settle, known after registration.
    spawned.next = new Error(PANE_NOT_LIVE_ERROR)
    const lateExit = depsFor({ ptyId: 'pty-1', consumed: true, start: null }, true, 3)
    await expect(attachPaneView(lateExit, request)).resolves.toEqual({
      state: 'exited',
      exitCode: 3
    })

    spawned.next = new Error('terminal_pane_closed')
    await expect(attachPaneView(bound, request)).resolves.toEqual({ state: 'unknown' })
    spawned.next = new Error('terminal_pane_owner_changed')
    await expect(attachPaneView(bound, request)).resolves.toEqual({ state: 'unstarted' })
  })

  it('refuses an attach that names a start input', async () => {
    await expect(
      attachPaneView(depsFor({ ptyId: 'pty-1', consumed: true, start: null }), {
        ...request,
        command: 'echo started'
      })
    ).rejects.toThrow('pane_attach_request_invalid')
    expect(spawned.calls).toEqual([])
  })
})
