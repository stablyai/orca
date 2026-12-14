import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { getPtyEffectiveShell } from '../../../runtime/terminal/output/terminal-model-query-authority'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { completePaneAdoption } from './complete-pane-adoption'

describe('WSL shell record on stable-pane reattach', () => {
  it('records the WSL shell the daemon reports after an app restart', async () => {
    const runtime = new OrcaRuntimeService()
    const ptyId = 'pty-adopt-wsl'
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: completePaneAdoption only invokes provider.spawn during attach.
    const provider = {
      spawn: async () => ({ id: ptyId, isReattach: true, wslDistro: 'Ubuntu' })
    } as unknown as IPtyProvider
    try {
      await completePaneAdoption({
        runtime,
        store: undefined,
        provider,
        connectionId: null,
        spawnOptions: { cols: 80, rows: 24 },
        owner: { tabId: 'tab-adopt-wsl', leafId: '33333333-3333-4333-8333-333333333333', ptyId },
        worktreeId: 'folder:notes'
      })

      expect(getPtyEffectiveShell(ptyId)).toBe('wsl.exe')
    } finally {
      clearProviderPtyState(ptyId, { exitProven: true })
      await runtime.onPtyExit(ptyId, 0)
    }
  })
})
