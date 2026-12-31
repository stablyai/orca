import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { placeEarlyAttachOutput } from '#shared/terminal/pty/lifecycle/early-attach-output'
import { FakeWindow } from '../delivery/pty-window-holder-test-harness'
import { wirePtyIpcSession } from '../delivery/wire-session'
import { createPtyIpcSession } from '../session'
import { completePaneAdoption } from './complete-pane-adoption'

const WORKTREE_ID = 'repo-1::/workspace'
const TAB_ID = 'tab-adopt-seq'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const GRID = { cols: 80, rows: 24 }

function createRuntime(): OrcaRuntimeService {
  const runtime = new OrcaRuntimeService()
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => GRID
  })
  return runtime
}

function establishProviderOffset(runtime: OrcaRuntimeService, ptyId: string, offset: number): void {
  runtime.parts.ingestion.onPtyData(ptyId, 'x'.repeat(offset), 1)
  runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
    ptyId,
    { value: 0, generation: 'reset' },
    offset
  )
}

describe('continued attach snapshotSeq during live output', () => {
  it('completePaneAdoption returns offset + providerSequence.value and preserves kitty flags when live output arrives during attach', async () => {
    const runtime = createRuntime()
    const ptyId = 'pty-adopt-live-seq'
    const offset = 10
    const daemonSnapshotSeq = 25
    try {
      establishProviderOffset(runtime, ptyId, offset)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
      const provider = {
        spawn: async () => {
          // Advance main's sequence past beforeAttach while the attach RPC is in flight.
          runtime.parts.ingestion.onPtyData(ptyId, 'a'.repeat(30), 2)
          return {
            id: ptyId,
            isReattach: true,
            snapshot: 'screen-contents',
            snapshotCols: GRID.cols,
            snapshotRows: GRID.rows,
            snapshotKittyKeyboardFlags: 1,
            providerSequence: { value: daemonSnapshotSeq, generation: 'continued' as const }
          }
        }
      } as unknown as IPtyProvider

      const adopted = await completePaneAdoption({
        runtime,
        store: undefined,
        provider,
        connectionId: null,
        spawnOptions: { cols: GRID.cols, rows: GRID.rows },
        owner: { tabId: TAB_ID, leafId: LEAF_ID, ptyId },
        worktreeId: WORKTREE_ID
      })

      expect(runtime.parts.output.getPtyOutputSequence(ptyId)).toBe(offset + 30)
      expect(adopted?.result.snapshotSeq).toBe(offset + daemonSnapshotSeq)
      expect(adopted?.result.snapshotKittyKeyboardFlags).toBe(1)
    } finally {
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.parts.exits.onPtyExit(ptyId, 0)
    }
  })

  it('places output that beats the first reattach reply against its snapshot, so none is repeated or lost', async () => {
    const runtime = createRuntime()
    const ptyId = 'pty-adopt-early-output'
    const pty = runtime.parts.registry.recordPtyWorktree(ptyId, WORKTREE_ID, { connected: true })
    const window = new FakeWindow()
    const session = createPtyIpcSession({ mainWindow: window.asDelivery(), runtime })
    wirePtyIpcSession(session)
    session.ptyWindowHolders.getDefaultSlot()!.dispatcherReady = true
    const print = (data: string): void =>
      session.acceptPtyDataForRenderer(
        { id: ptyId, data },
        runtime.parts.ingestion.onPtyData(ptyId, data, 2)
      )
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
      const provider = {
        spawn: async () => {
          print('one ')
          session.flushPendingData()
          // Still queued when the reply lands; the snapshot ends in the middle of it.
          print('two three ')
          return {
            id: ptyId,
            isReattach: true,
            snapshot: 'zero one two ',
            snapshotCols: GRID.cols,
            snapshotRows: GRID.rows,
            snapshotKittyKeyboardFlags: 1,
            providerSequence: { value: 5, generation: 'continued' as const, snapshotValue: 13 }
          }
        }
      } as unknown as IPtyProvider
      const adopted = await completePaneAdoption({
        runtime,
        store: undefined,
        provider,
        connectionId: null,
        spawnOptions: { cols: GRID.cols, rows: GRID.rows },
        owner: { tabId: TAB_ID, leafId: LEAF_ID, ptyId },
        worktreeId: WORKTREE_ID
      })
      print('four ')
      session.flushPendingData()
      print('five')
      session.flushPendingData()

      expect(pty.tailPartialLine).toBe('zero one two three four five')
      const early = adopted?.result.earlyOutput
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeWindow records the payloads main sent on pty:data.
      const sent = window.webContents.sentOn('pty:data') as { data: string; seq?: number }[]
      expect(adopted?.result.snapshotSeq).toBeUndefined()
      expect(early?.snapshotSeq).toBe(13)
      // Each end position counts from the start of the terminal, as if the numbering had never changed.
      expect(sent.map((chunk) => [chunk.data, placeEarlyAttachOutput(early!, chunk)?.seq])).toEqual(
        [
          ['one ', 9],
          ['two three four ', 24],
          ['five', 28]
        ]
      )
    } finally {
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.parts.exits.onPtyExit(ptyId, 0)
      session.ptyWindowHolders.dispose()
    }
  })

  it('reads everything once from a position given out before the saved text was joined', async () => {
    const runtime = createRuntime()
    const ptyId = 'pty-adopt-position'
    const pty = runtime.parts.registry.recordPtyWorktree(ptyId, WORKTREE_ID, { connected: true })
    const handle = runtime.parts.records.terminalHandles.issuePty(pty)
    const read = (cursor: number) => runtime.parts.queries.readTerminal(handle, { cursor })
    let given: Awaited<ReturnType<typeof read>> | undefined
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
      const provider = {
        spawn: async () => {
          runtime.parts.ingestion.onPtyData(ptyId, 'L3\r\nL4\r\n', 2)
          given = await read(0)
          return {
            id: ptyId,
            isReattach: true,
            snapshot: 'L1\r\nL2\r\n',
            snapshotCols: GRID.cols,
            snapshotRows: GRID.rows,
            providerSequence: { value: 8, generation: 'continued' as const }
          }
        }
      } as unknown as IPtyProvider
      await completePaneAdoption({
        runtime,
        store: undefined,
        provider,
        connectionId: null,
        spawnOptions: GRID,
        owner: { tabId: TAB_ID, leafId: LEAF_ID, ptyId },
        worktreeId: WORKTREE_ID
      })
      runtime.parts.ingestion.onPtyData(ptyId, 'L5\r\n', 3)
      expect(given?.tail).toEqual(['L3', 'L4'])
      const joined = await read(Number(given?.nextCursor))
      expect(joined.tail).toEqual(['L1', 'L2', 'L3', 'L4', 'L5'])
      runtime.parts.ingestion.onPtyData(ptyId, 'L6\r\n', 4)
      expect((await read(Number(joined.nextCursor))).tail).toEqual(['L6'])
    } finally {
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.parts.exits.onPtyExit(ptyId, 0)
    }
  })
})
