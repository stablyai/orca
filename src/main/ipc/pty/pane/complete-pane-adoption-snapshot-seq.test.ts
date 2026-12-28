import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { clearProviderPtyState } from '../provider/state-cleanup'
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
})
