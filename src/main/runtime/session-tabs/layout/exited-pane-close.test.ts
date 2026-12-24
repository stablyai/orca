import { beforeAll, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { bindPaneFirst } from '../../terminal/layout/bind-first-pane.test-fixture'
import {
  setupTerminals,
  WORKTREE_ID
} from '../../terminal/layout/orca-runtime-layout-owner-start-fixture'

beforeAll(() => {
  const userDataPath = join(tmpdir(), 'orca-exited-pane-close-absent')
  setAppEnvironment({
    getAppPath: () => userDataPath,
    getPath: () => userDataPath,
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

/** A split tab in an open window, whose first `exited` panes' processes ended while main keeps them. */
async function splitTab(exited: number) {
  const { runtime, terminals, showInWindow } = await setupTerminals(1)
  const [first] = terminals
  if (!first?.tabId) {
    throw new Error('no terminal started')
  }
  const { tabId } = first
  await runtime.splitTerminal(first.handle, { direction: 'horizontal' })
  await showInWindow(tabId)
  const panes = async () =>
    (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals.map(
      ({ handle, leafId, ptyId }) => ({ handle, paneKey: `${tabId}:${leafId}`, ptyId })
    )
  const started = await panes()
  for (const { ptyId } of started.slice(0, exited)) {
    await runtime.onPtyExit(ptyId!, -1, undefined, { hostExitConfirmed: true })
  }
  const [dead, sibling] = await panes()
  if (!dead || !sibling || dead.ptyId !== null) {
    throw new Error('the exited pane is not listed')
  }
  /** Runs `meanwhile` once a close reaches main's layout, before it is written. */
  const beforeCommit = (meanwhile: () => Promise<unknown>): void => {
    const apply = runtime.applyLayoutCommand.bind(runtime)
    vi.spyOn(runtime, 'applyLayoutCommand').mockImplementationOnce(async (command, run) => {
      await meanwhile()
      return apply(command, run)
    })
  }
  return { runtime, dead, sibling, siblingPtyId: started[1]!.ptyId!, panes, beforeCommit }
}

/** A tab of `count` panes saved by an earlier run, whose terminals this run's host has not registered. */
async function savedTab(count: 1 | 2, worktreeId = WORKTREE_ID) {
  const earlier = await setupTerminals(1, undefined, [worktreeId])
  if (count === 2) {
    await earlier.runtime.splitTerminal(earlier.terminals[0]!.handle, { direction: 'horizontal' })
  }
  const { runtime, store } = await setupTerminals(0, undefined, [worktreeId])
  const listProcesses = vi.fn(async (): Promise<PtyProcessInfo[]> => [])
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    // Knows only terminals attached in this run.
    hasPty: () => false,
    listProcesses,
    listLocalProcessesForExitProof: async () => ({
      processes: await listProcesses(),
      inProcessOwner: false
    })
  })
  const saved = earlier.store.getWorkspaceSession()
  store.setWorkspaceSession(saved)
  runtime.attachWindow(1)
  await runtime.syncWindowGraph(1, { tabs: [], leaves: [] })
  const panes = async () => (await runtime.listTerminals(`id:${worktreeId}`)).terminals
  const listed = await panes()
  if (listed.length !== count || listed.some(({ ptyId }) => ptyId !== null)) {
    throw new Error('the saved panes are not listed as ended')
  }
  const [layout] = Object.values(saved.terminalLayoutsByTabId)
  const siblingPtyId = layout?.ptyIdsByLeafId?.[listed.at(-1)!.leafId]
  return { runtime, dead: listed[0]!, siblingPtyId, listProcesses, panes }
}

describe('closing an exited pane by handle', () => {
  it('closes only that pane, and never a tab whose sibling still runs', async () => {
    const { runtime, dead, sibling, siblingPtyId, panes } = await splitTab(1)

    await expect(runtime.closeTerminalTab(dead.handle)).rejects.toThrow('terminal_tab_live')
    expect(await panes()).toEqual([dead, sibling])

    await runtime.closeTerminal(dead.handle)
    expect(await panes()).toEqual([sibling])
    expect(runtime.isPtyStopRequested(siblingPtyId)).toBe(false)
  })

  it('closes a tab whose every process ended', async () => {
    const { runtime, dead, panes } = await splitTab(2)
    await runtime.closeTerminalTab(dead.handle)
    expect(await panes()).toEqual([])
  })

  it('refuses the tab when a pane starts in it before main writes the close', async () => {
    const { runtime, dead, panes, beforeCommit } = await splitTab(2)
    beforeCommit(() =>
      runtime.applyLayoutCommand({
        type: 'splitPane',
        workspace: WORKTREE_ID,
        tabId: dead.paneKey.split(':')[0]!,
        leafId: dead.paneKey.split(':')[1]!,
        direction: 'vertical',
        newLeafId: '33333333-3333-4333-8333-333333333333'
      })
    )
    await expect(runtime.closeTerminalTab(dead.handle)).rejects.toThrow('terminal_tab_live')
    expect(await panes()).toHaveLength(3)
  })

  it.each(['closeTerminal', 'closeTerminalTab'] as const)(
    'refuses %s once the pane restarts before main writes the close',
    async (close) => {
      const { runtime, dead, panes, beforeCommit } = await splitTab(2)
      const [tabId = ''] = dead.paneKey.split(':')
      const restart = {
        type: 'restartPane' as const,
        workspace: WORKTREE_ID,
        tabId,
        paneKey: dead.paneKey
      }
      beforeCommit(() => runtime.applyLayoutCommand(restart))
      await expect(runtime[close](dead.handle)).rejects.toThrow('terminal_handle_stale')
      expect(await panes()).toHaveLength(2)
    }
  )

  it.each([
    ['closeTerminal', 1],
    ['closeTerminal', 2],
    ['closeTerminalTab', 1]
  ] as const)('%s closes a pane whose restart hangs in a tab of %i', async (close, count) => {
    const { runtime, dead, panes } = await savedTab(count)
    const asked = Promise.withResolvers<void>()
    runtime.setPtyController({
      spawn: () => {
        asked.resolve()
        return new Promise<never>(() => {})
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    await runtime.applyLayoutCommand({
      type: 'restartPane',
      workspace: WORKTREE_ID,
      tabId: dead.tabId,
      paneKey: `${dead.tabId}:${dead.leafId}`
    })
    await asked.promise
    const [starting] = await panes()
    await runtime[close](starting!.handle)
    expect(await panes()).toHaveLength(count - 1)
  })

  it('stops the terminals a saved SSH split still binds, closed pane by pane', async () => {
    const { runtime, panes } = await savedTab(2)
    const stopAndWait = vi.fn(async (_ptyId: string) => true)
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      stopAndWait,
      getForegroundProcess: async () => null
    })
    const bound = ['ssh:host-1@@pty-1', 'ssh:host-1@@pty-2']
    for (const [index, { tabId, leafId }] of (await panes()).entries()) {
      bindPaneFirst(runtime, { worktreeId: WORKTREE_ID, tabId, leafId, ptyId: bound[index]! })
    }
    const saved = await panes()
    expect(saved.map(({ ptyId }) => ptyId)).toEqual([null, null])
    for (const { handle } of saved) {
      await runtime.closeTerminal(handle)
    }
    expect(await panes()).toEqual([])
    expect(stopAndWait.mock.calls.map(([ptyId]) => ptyId)).toEqual([
      'ssh:host-1@@pty-1',
      'ssh:host-1@@pty-2'
    ])
  })

  it.each([
    ['closeTerminal', 1, 0],
    ['closeTerminal', 2, 1],
    ['closeTerminalTab', 2, 0]
  ] as const)('%s closes a tab of %i saved panes after a restart', async (close, count, left) => {
    const { runtime, dead, panes } = await savedTab(count)
    await runtime[close](dead.handle)
    expect(await panes()).toHaveLength(left)
  })

  it.each([
    ['worktree', WORKTREE_ID],
    ['floating workspace', FLOATING_TERMINAL_WORKTREE_ID]
  ])('refuses a saved %s tab whose sibling still runs, or may', async (_, worktreeId) => {
    const { runtime, dead, siblingPtyId, listProcesses, panes } = await savedTab(2, worktreeId)
    if (!siblingPtyId) {
      throw new Error('the sibling has no saved terminal')
    }
    listProcesses.mockRejectedValueOnce(new Error('no answer'))
    await expect(runtime.closeTerminalTab(dead.handle)).rejects.toThrow('terminal_tab_live')
    listProcesses.mockResolvedValue([{ id: siblingPtyId, cwd: '/workspace', title: 'zsh' }])
    await expect(runtime.closeTerminalTab(dead.handle)).rejects.toThrow('terminal_tab_live')
    expect(await panes()).toHaveLength(2)
    expect(runtime.isPtyStopRequested(siblingPtyId)).toBe(false)
  })
})
