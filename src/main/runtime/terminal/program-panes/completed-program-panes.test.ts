import { expect, it } from 'vitest'
import type { TerminalCompletedOutput } from '../../../../shared/terminal/pty/launch/terminal-completed-output'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { CompletedProgramPanes } from './completed-program-panes'

type ExitListener = (
  exit: { code: number; cause: TerminalExitCause },
  incarnationId: string | null,
  output?: TerminalCompletedOutput
) => void

const exited = (exitCode: number) => ({ exitCode, exitCause: { kind: 'exited', exitCode } })

function harness() {
  const listeners = new Map<string, ExitListener>()
  const heldModels = new Set<string>()
  const open = new Set<string>()
  const panes = new CompletedProgramPanes({
    holdModelThroughExit: (ptyId) => {
      heldModels.add(ptyId)
      return () => heldModels.delete(ptyId)
    },
    observeExit: (ptyId, onExit) => {
      listeners.set(ptyId, onExit)
      return () => listeners.delete(ptyId)
    },
    readModel: async () => ({ data: 'model screen', cols: 80, rows: 24 }),
    paneExists: (pane) => open.has(pane.tabId)
  })
  const pane = { worktreeId: 'repo::/wt', tabId: 'tab-1', leafId: 'leaf-1', ptyId: 'pty-1' }
  open.add(pane.tabId)
  const exit = (
    code: number,
    incarnationId: string | null,
    output?: TerminalCompletedOutput,
    cause: TerminalExitCause = { kind: 'exited', exitCode: code }
  ) => listeners.get(pane.ptyId)?.({ code, cause }, incarnationId, output)
  return { panes, pane, listeners, heldModels, open, exit }
}

const ownerOutput = { data: 'device code ABCD', cols: 100, rows: 30, truncated: false }

it('keeps an exit that lands before the create reply, then fences other incarnations', async () => {
  const { panes, pane, listeners, heldModels, exit } = harness()
  panes.track(pane)
  exit(3, 'inc-1', ownerOutput)
  panes.commit(pane.ptyId, { tabId: pane.tabId, incarnationId: 'inc-1' })

  expect(await panes.settledCompletedOutput(pane.ptyId)).toEqual({ ...ownerOutput, ...exited(3) })
  expect(panes.hasExited(pane.ptyId, 'inc-1')).toBe(true)
  expect(panes.hasExited(pane.ptyId, 'inc-2')).toBe(false)
  expect(listeners.size).toBe(0)
  expect(heldModels.size).toBe(0)
})

it('drops a reply-time exit of another incarnation and keeps waiting for its own', async () => {
  const { panes, pane, exit } = harness()
  panes.track(pane)
  exit(0, 'stale', ownerOutput)
  panes.commit(pane.ptyId, { tabId: pane.tabId, incarnationId: 'inc-1' })
  expect(panes.hasExited(pane.ptyId)).toBe(false)
  expect(await panes.settledCompletedOutput(pane.ptyId)).toBeNull()
  exit(2, 'inc-1')
  expect(await panes.settledCompletedOutput(pane.ptyId)).toMatchObject({
    data: 'model screen',
    ...exited(2)
  })
})

it('reads the held model when the owner sent no screen after attach', async () => {
  const { panes, pane, exit } = harness()
  panes.track(pane)
  panes.commit(pane.ptyId, { tabId: pane.tabId, incarnationId: 'inc-1' })
  exit(1, 'inc-1')
  expect(await panes.settledCompletedOutput(pane.ptyId)).toEqual({
    data: 'model screen',
    cols: 80,
    rows: 24,
    truncated: false,
    ...exited(1)
  })
})

it('releases the record, listener and model on close, replacement and removal', async () => {
  for (const retire of ['close', 'replace', 'remove', 'tab-gone'] as const) {
    const { panes, pane, listeners, heldModels, open } = harness()
    panes.track(pane)
    panes.commit(pane.ptyId, { tabId: pane.tabId, incarnationId: 'inc-1' })
    if (retire === 'close') {
      panes.retirePane(pane.tabId, pane.leafId)
    } else if (retire === 'replace') {
      panes.retirePane(pane.tabId, pane.leafId, 'pty-2')
    } else if (retire === 'remove') {
      expect(panes.retireWorktree(pane.worktreeId)).toEqual([pane.ptyId])
    } else {
      open.delete(pane.tabId)
      expect(await panes.settledCompletedOutput(pane.ptyId)).toBeNull()
    }
    expect(panes.ownsPane(pane.ptyId)).toBe(false)
    expect(panes.ptyForPane(pane.tabId, pane.leafId)).toBeUndefined()
    expect(panes.worktreeIds()).toEqual([])
    expect(listeners.size).toBe(0)
    expect(heldModels.size).toBe(0)
  }
})

it('keeps the replying incarnation’s exit when an older one also ended before the reply', async () => {
  const { panes, pane, exit } = harness()
  panes.track(pane)
  exit(0, 'inc-old', { ...ownerOutput, data: 'old screen' })
  exit(5, 'inc-new', ownerOutput)
  panes.commit(pane.ptyId, { tabId: pane.tabId, incarnationId: 'inc-new' })
  expect(await panes.settledCompletedOutput(pane.ptyId)).toEqual({ ...ownerOutput, ...exited(5) })
})

it('retires the previous program when another one starts in the same pane', () => {
  const { panes, pane, listeners, heldModels } = harness()
  panes.track(pane)
  panes.commit(pane.ptyId, { tabId: pane.tabId, incarnationId: 'inc-1' })
  panes.track({ ...pane, ptyId: 'pty-2' })
  expect(panes.ownsPane(pane.ptyId)).toBe(false)
  expect(panes.ptyForPane(pane.tabId, pane.leafId)).toBe('pty-2')
  expect([...listeners.keys()]).toEqual(['pty-2'])
  expect([...heldModels]).toEqual(['pty-2'])
})

it('keeps a status the host could not report as unknown, never as a numeric success', async () => {
  const { panes, pane, exit } = harness()
  panes.track(pane)
  panes.commit(pane.ptyId, { tabId: pane.tabId, incarnationId: 'inc-1' })
  const cause = { kind: 'unknown', reason: 'host_status_unavailable' } as const
  // The wire still carries a legacy 0 beside the cause.
  exit(0, 'inc-1', ownerOutput, cause)
  expect(await panes.settledCompletedOutput(pane.ptyId)).toEqual({
    ...ownerOutput,
    exitCode: null,
    exitCause: cause
  })
})
