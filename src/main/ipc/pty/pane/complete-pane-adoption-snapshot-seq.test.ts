import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import type { PtyRuntimeControllerDeps } from '../runtime/controller-deps'
import { executePtySpawn } from '../spawn/spawn-execute'
import { completePaneAdoption } from './complete-pane-adoption'

const WORKTREE_ID = 'repo-1::/workspace'
const TAB_ID = 'tab-adopt-seq'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const GRID = { cols: 80, rows: 24 }

function createRuntime(): OrcaRuntimeService {
  const runtime = new OrcaRuntimeService()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => GRID
  })
  return runtime
}

function establishProviderOffset(runtime: OrcaRuntimeService, ptyId: string, offset: number): void {
  runtime.onPtyData(ptyId, 'x'.repeat(offset), 1)
  runtime.synchronizePtyOutputSequenceFromProvider(ptyId, { value: 0, generation: 'reset' }, offset)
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
          runtime.onPtyData(ptyId, 'a'.repeat(30), 2)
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

      expect(runtime.getPtyOutputSequence(ptyId)).toBe(offset + 30)
      expect(adopted?.result.snapshotSeq).toBe(offset + daemonSnapshotSeq)
      expect(adopted?.result.snapshotKittyKeyboardFlags).toBe(1)
    } finally {
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('completePaneAdoption returns offset + providerSequence.value when daemon snapshot leads main stream while idle', async () => {
    const runtime = createRuntime()
    const ptyId = 'pty-adopt-ahead-seq'
    const offset = 10
    const daemonSnapshotSeq = 25
    try {
      establishProviderOffset(runtime, ptyId, offset)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
      const provider = {
        spawn: async () => ({
          id: ptyId,
          isReattach: true,
          snapshot: 'screen-contents',
          snapshotCols: GRID.cols,
          snapshotRows: GRID.rows,
          providerSequence: { value: daemonSnapshotSeq, generation: 'continued' as const }
        })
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

      expect(runtime.getPtyOutputSequence(ptyId)).toBe(offset)
      expect(adopted?.result.snapshotSeq).toBe(offset + daemonSnapshotSeq)
    } finally {
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.onPtyExit(ptyId, 0)
    }
  })

  it('executePtySpawn records offset + providerSequence.value during live reattach without kitty flags', async () => {
    const runtime = createRuntime()
    const previous = getLocalPtyProvider()
    const ptyId = 'pty-spawn-live-seq'
    const offset = 10
    const daemonSnapshotSeq = 25
    try {
      establishProviderOffset(runtime, ptyId, offset)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executePtySpawn only invokes provider.spawn on this path.
      const provider = {
        spawn: async () => {
          runtime.onPtyData(ptyId, 'b'.repeat(30), 2)
          return {
            id: ptyId,
            isReattach: true,
            snapshot: 'screen-contents',
            snapshotCols: GRID.cols,
            snapshotRows: GRID.rows,
            providerSequence: { value: daemonSnapshotSeq, generation: 'continued' as const }
          }
        }
      } as unknown as IPtyProvider
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: executePtySpawn only reads runtime and trustedTerminalHandleEnv here.
      const deps = {
        runtime,
        trustedTerminalHandleEnv: new Set<string>()
      } as unknown as PtyRuntimeControllerDeps
      const ctx = createRuntimePtySpawnState(deps, {
        cols: GRID.cols,
        rows: GRID.rows,
        worktreeId: WORKTREE_ID,
        sessionId: ptyId
      })
      setLocalPtyProvider(provider)
      ctx.provider = provider
      ctx.spawnOptions = { cols: GRID.cols, rows: GRID.rows, sessionId: ptyId }

      await executePtySpawn(ctx, { sessionId: ptyId, paneKey: null }, async () => {})

      expect(runtime.getPtyOutputSequence(ptyId)).toBe(offset + 30)
      expect(ctx.provedSnapshotSeq).toBe(offset + daemonSnapshotSeq)
    } finally {
      setLocalPtyProvider(previous)
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.onPtyExit(ptyId, 0)
    }
  })
})

describe('Kitty flags across app restart then same-process reattach', () => {
  it('first attach after restart and a later reattach both carry flags at the daemon snapshot boundary', async () => {
    const runtime = createRuntime()
    const ptyId = 'pty-restart-then-reattach'
    const attach = (value: number, flags: number, liveDuringAttach = 0) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
      const provider = {
        spawn: async () => {
          if (liveDuringAttach > 0) {
            runtime.onPtyData(ptyId, 'c'.repeat(liveDuringAttach), 3)
          }
          return {
            id: ptyId,
            isReattach: true,
            snapshot: 'screen-contents',
            snapshotCols: GRID.cols,
            snapshotRows: GRID.rows,
            snapshotKittyKeyboardFlags: flags,
            providerSequence: { value, generation: 'continued' as const }
          }
        }
      } as unknown as IPtyProvider
      return completePaneAdoption({
        runtime,
        store: undefined,
        provider,
        connectionId: null,
        spawnOptions: { cols: GRID.cols, rows: GRID.rows },
        owner: { tabId: TAB_ID, leafId: LEAF_ID, ptyId },
        worktreeId: WORKTREE_ID
      })
    }
    try {
      // Restart: main has no provider offset yet, so the daemon sequence becomes main's domain.
      const restarted = await attach(40, 1)
      expect(restarted?.result.snapshotSeq).toBe(40)
      expect(restarted?.result.snapshotKittyKeyboardFlags).toBe(1)
      runtime.onPtyData(ptyId, 'd'.repeat(5), 4)

      // Unpark/reload in the same run, with output racing the attach.
      const reattached = await attach(45, 3, 7)
      expect(runtime.getPtyOutputSequence(ptyId)).toBe(52)
      expect(reattached?.result.snapshotSeq).toBe(45)
      expect(reattached?.result.snapshotKittyKeyboardFlags).toBe(3)
    } finally {
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.onPtyExit(ptyId, 0)
    }
  })
})
