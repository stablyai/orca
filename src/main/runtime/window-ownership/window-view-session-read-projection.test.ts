import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { windowViewPatchForMain } from '../../persistence/window-save-view'
import { projectWindowSessionForRead } from './window-view-session-read-projection'
import { fenceWindowSessionPatch } from './window-view-save-fence'

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('projectWindowSessionForRead', () => {
  it('preserves pop-out sleeping-agent records on a paired-server partition when main reads and saves', () => {
    const runtimeHost = toRuntimeExecutionHostId('env1')
    const wsMain = 'repo-b::/main'
    const wsPopout = 'repo-a::/popout'
    const owners = new Map([
      [workspaceIdentityOf(runtimeHost, wsMain), MAIN_WINDOW_KEY],
      [workspaceIdentityOf(runtimeHost, wsPopout), 'win-popout']
    ])
    const ownerOf = (ws: ReturnType<typeof workspaceIdentityOf>): string =>
      owners.get(ws) ?? MAIN_WINDOW_KEY

    const stored = {
      activeRepoId: 'repo-b',
      activeWorktreeId: wsMain,
      activeTabId: 'tab-main',
      tabsByWorktree: {
        [wsMain]: [
          {
            id: 'tab-main',
            ptyId: null,
            worktreeId: wsMain,
            title: 'Main',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [wsPopout]: [
          {
            id: 'tab-popout',
            ptyId: null,
            worktreeId: wsPopout,
            title: 'Popout',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ]
      },
      terminalLayoutsByTabId: {
        'tab-main': { root: null, activeLeafId: null, expandedLeafId: null },
        'tab-popout': { root: null, activeLeafId: null, expandedLeafId: null }
      },
      sleepingAgentSessionsByPaneKey: {
        'pane-main': {
          paneKey: 'pane-main',
          worktreeId: wsMain,
          tabId: 'tab-main',
          agent: 'claude' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-main' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 1,
          updatedAt: 1
        },
        'pane-popout': {
          paneKey: 'pane-popout',
          worktreeId: wsPopout,
          tabId: 'tab-popout',
          agent: 'codex' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-popout' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 2,
          updatedAt: 2
        }
      }
    }

    // Main reads the paired-server partition, adds its own sleeping-agent record, and saves.
    const mainRead = projectWindowSessionForRead(
      stored,
      runtimeHost,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    const incomingPatch = {
      sleepingAgentSessionsByPaneKey: {
        ...mainRead.sleepingAgentSessionsByPaneKey,
        'pane-main-2': {
          paneKey: 'pane-main-2',
          worktreeId: wsMain,
          tabId: 'tab-main',
          agent: 'claude' as const,
          providerSession: { key: 'session_id' as const, id: 'sess-main-2' },
          prompt: '',
          state: 'done' as const,
          capturedAt: 3,
          updatedAt: 3
        }
      }
    }
    const { patch: fenced } = fenceWindowSessionPatch(
      stored,
      incomingPatch,
      runtimeHost,
      MAIN_WINDOW_KEY,
      ownerOf,
      true
    )
    const { patch: savedPatch } = windowViewPatchForMain(stored, fenced, runtimeHost, undefined)
    const nextStored = { ...stored, ...savedPatch }
    expect(Object.keys(nextStored.sleepingAgentSessionsByPaneKey ?? {}).sort()).toEqual([
      'pane-main',
      'pane-main-2',
      'pane-popout'
    ])

    // A pop-out window's save on the same partition must also preserve main's records.
    const { patch: popoutFenced } = fenceWindowSessionPatch(
      nextStored,
      { sleepingAgentSessionsByPaneKey: {} },
      runtimeHost,
      'win-popout',
      ownerOf,
      true
    )
    const afterPopout = { ...nextStored, ...popoutFenced }
    expect(Object.keys(afterPopout.sleepingAgentSessionsByPaneKey ?? {}).sort()).toEqual([
      'pane-main',
      'pane-main-2',
      'pane-popout'
    ])
  })
})
