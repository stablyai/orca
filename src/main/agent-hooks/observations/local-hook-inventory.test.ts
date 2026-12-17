import { describe, expect, it, vi } from 'vitest'
import type { PtyProcessInfo } from '../../providers/pty/process-info'
import { createLocalHookInventoryReader } from './local-hook-inventory'
import {
  createLocalHookPaneRootResolver,
  createLocalTmuxManagedPtyResolver
} from './local-tmux-managed-pty'

const standardRow: PtyProcessInfo = {
  id: 'folder:fixture@@standard',
  paneKey: 'tab:standard',
  worktreeId: 'folder:fixture',
  rootProcessId: 42,
  incarnationId: 'standard-incarnation',
  cwd: '/tmp',
  title: ''
}
const rexRow: PtyProcessInfo = {
  ...standardRow,
  id: 'folder:fixture@@rex-fixture',
  paneKey: 'tab:rex',
  rootProcessId: 43,
  incarnationId: 'rex-incarnation'
}
function fixture() {
  const ids = new Map([
    [standardRow.paneKey!, standardRow.id],
    [rexRow.paneKey!, rexRow.id]
  ])
  const standard = { listProcesses: vi.fn(async () => [standardRow]) }
  const rex = { listProcesses: vi.fn(async () => [rexRow]) }
  const getStandard = vi.fn(() => standard)
  const getRex = vi.fn<() => typeof rex | undefined>(() => rex)
  const read = createLocalHookInventoryReader({
    getPtyId: (pane) => ids.get(pane),
    getStandard,
    getRex
  })
  return {
    ids,
    standard,
    rex,
    getStandard,
    getRex,
    read,
    root: createLocalHookPaneRootResolver(read)
  }
}

describe('local hook inventory isolation', () => {
  it('preserves Default root evidence when Rex fails and coalesces same-owner reads', async () => {
    const f = fixture()
    f.rex.listProcesses.mockRejectedValue(new Error('Rex inventory busy'))
    const [standard, same, rex] = await Promise.all([
      f.root(standardRow.paneKey!, standardRow.worktreeId),
      f.root(standardRow.paneKey!, standardRow.worktreeId),
      f.root(rexRow.paneKey!, rexRow.worktreeId)
    ])
    expect(standard).toEqual({ pid: 42, incarnation: 'standard-incarnation' })
    expect(same).toEqual(standard)
    expect(rex).toBeNull()
    expect(f.standard.listProcesses).toHaveBeenCalledOnce()
    expect(f.rex.listProcesses).toHaveBeenCalledOnce()
    if (process.platform !== 'win32') {
      expect(await createLocalTmuxManagedPtyResolver(f.read)(standardRow.paneKey!)).toMatchObject({
        pid: 42
      })
    }
  })

  it('preserves Rex root evidence when Default fails and does not fall back if Rex disappears', async () => {
    const f = fixture()
    f.standard.listProcesses.mockRejectedValue(new Error('daemon unavailable'))
    expect(await f.root(rexRow.paneKey!, rexRow.worktreeId)).toEqual({
      pid: 43,
      incarnation: 'rex-incarnation'
    })
    expect(f.standard.listProcesses).not.toHaveBeenCalled()
    expect(await f.root(standardRow.paneKey!, standardRow.worktreeId)).toBeNull()
    f.getRex.mockReturnValue(undefined)
    expect(await f.root(rexRow.paneKey!, rexRow.worktreeId)).toBeNull()
    expect(f.standard.listProcesses).toHaveBeenCalledOnce()
  })

  it('requires a complete unique spawn-pane snapshot when the PTY ID is not mapped', async () => {
    const f = fixture()
    f.ids.clear()
    f.rex.listProcesses.mockRejectedValueOnce(new Error('Rex inventory deadline elapsed'))
    expect(await f.root(standardRow.paneKey!, standardRow.worktreeId)).toBeNull()
    f.rex.listProcesses.mockResolvedValueOnce([{ ...rexRow, paneKey: standardRow.paneKey }])
    expect(await f.root(standardRow.paneKey!, standardRow.worktreeId)).toBeNull()
    const g = fixture()
    g.ids.clear()
    expect(await g.root(standardRow.paneKey!, standardRow.worktreeId)).toEqual({
      pid: 42,
      incarnation: 'standard-incarnation'
    })
    expect(await g.root(rexRow.paneKey!, rexRow.worktreeId)).toEqual({
      pid: 43,
      incarnation: 'rex-incarnation'
    })
  })

  it('rejects an in-flight answer when the owner or pane mapping changes', async () => {
    const f = fixture()
    const result = Promise.withResolvers<PtyProcessInfo[]>()
    f.standard.listProcesses.mockReturnValueOnce(result.promise)
    const pending = f.root(standardRow.paneKey!, standardRow.worktreeId)
    f.getStandard.mockReturnValue({ listProcesses: vi.fn(async () => []) })
    result.resolve([standardRow])
    expect(await pending).toBeNull()
    const g = fixture()
    const rows = Promise.withResolvers<PtyProcessInfo[]>()
    g.rex.listProcesses.mockReturnValueOnce(rows.promise)
    const remapped = g.root(rexRow.paneKey!, rexRow.worktreeId)
    g.ids.set(rexRow.paneKey!, standardRow.id)
    rows.resolve([rexRow])
    expect(await remapped).toBeNull()
  })
})
