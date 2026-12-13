import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { buildMirroredTerminalTabs } from './terminal-build'

const pendingSurface = (parentTabId: string, slept: boolean) => ({
  type: 'terminal',
  id: `${parentTabId}::leaf`,
  parentTabId,
  leafId: 'leaf',
  title: 'Terminal',
  isActive: true,
  status: 'pending-handle',
  terminal: null,
  ...(slept
    ? {
        agentStatus: {
          state: 'done',
          prompt: '',
          updatedAt: 1,
          agentType: 'claude',
          paneSleep: { ptyId: 'host-pty' }
        }
      }
    : {})
})

describe('buildMirroredTerminalTabs', () => {
  it('drops a host-slept pane from live activity but keeps a briefly pending one', () => {
    const slept = toWebTerminalSurfaceTabId('slept')
    const pending = toWebTerminalSurfaceTabId('pending')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the terminal surface fields the build reads.
    const snapshot = {
      worktree: 'ws',
      tabs: [pendingSurface('slept', true), pendingSurface('pending', false)]
    } as unknown as RuntimeMobileSessionTabsResult
    const layout = (ptyId: string) => ({
      root: { type: 'leaf' as const, leafId: 'leaf' },
      activeLeafId: 'leaf',
      expandedLeafId: null,
      ptyIdsByLeafId: { leaf: ptyId }
    })

    const built = buildMirroredTerminalTabs(
      snapshot,
      'env',
      new Map(),
      { [slept]: layout('pty-slept'), [pending]: layout('pty-pending') },
      { [slept]: ['pty-slept'], [pending]: ['pty-pending'] },
      0,
      1,
      undefined,
      'local'
    )

    const byId = new Map(built.map((entry) => [entry.tab.id, entry]))
    expect(byId.get(slept)?.ptyIds).toEqual([])
    expect(byId.get(slept)?.layout.ptyIdsByLeafId).toEqual({ leaf: 'pty-slept' })
    expect(byId.get(slept)?.tab.ptyId).toBe('pty-slept')
    expect(byId.get(pending)?.ptyIds).toEqual(['pty-pending'])
  })
})
