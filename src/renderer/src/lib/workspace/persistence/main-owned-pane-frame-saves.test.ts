import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { applyWorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import { buildWorkspaceSessionPayload } from './workspace-session'
import { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import { forgetWindowLayoutCopies } from './main-owned-session-saves'
import { setWindowOwnership } from './main-owned-session-write-dedup.test-fixture'
import type { SessionApi } from './workspace-session-host-persistence'
import { subscribeWorkspaceSessionHostWrites } from './workspace-session-host-write-subscriber'

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const LEAF_SSH = '33333333-3333-4333-8333-333333333333'

type RecordedCall = {
  hostId: ExecutionHostId | undefined
  patch: WorkspaceSessionEntriesPatch
  view: WindowViewRecord | undefined
}

function createRecordingSessionApi(calls: RecordedCall[]): SessionApi {
  return {
    get: vi.fn(async () => getDefaultWorkspaceSession()),
    patch: vi.fn(async () => {}),
    patchEntries: vi.fn(async (patch, hostId, _relays, view) => {
      calls.push({ hostId, patch, view })
      return { status: 'applied' as const }
    })
  }
}

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('main-owned pane frame session saves', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', {
      api: { worktrees: { updateMeta: vi.fn(async () => {}) } }
    })
    setWindowOwnership({ windowKey: MAIN_WINDOW_KEY, windowKind: 'main' })
    forgetWindowLayoutCopies()
    resetLayoutFallbackCounters()
  })

  afterEach(() => {
    forgetWindowLayoutCopies()
    setWindowOwnership(null)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('keeps split/reorder/close pane frames and split PTY binds at 0 whole_host_split while persisting window-local activeLeafId, scrollback, and live-presence transitions with full-recompute oracle parity', async () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    try {
      const localRepo = { ...TEST_REPO, id: 'repo-local', executionHostId: 'local' as const }
      const sshRepo = {
        ...TEST_REPO,
        id: 'repo-ssh',
        connectionId: 'target-1',
        executionHostId: 'ssh:target-1' as const
      }
      const localWt = makeWorktree({ id: 'repo-local::/wt-0', repoId: 'repo-local', path: '/wt-0' })
      const sshWt = makeWorktree({
        id: 'repo-ssh::/wt-0',
        repoId: 'repo-ssh',
        path: '/wt-0',
        hostId: 'ssh:target-1'
      })

      const store = createTestStore()
      seedStore(store, {
        repos: [localRepo, sshRepo],
        worktreesByRepo: { 'repo-local': [localWt], 'repo-ssh': [sshWt] },
        activeRepoId: 'repo-local',
        activeWorktreeId: localWt.id,
        activeTabId: 'tab-local',
        tabsByWorktree: {
          [localWt.id]: [makeTab({ id: 'tab-local', worktreeId: localWt.id, ptyId: 'pty-a' })],
          [sshWt.id]: [makeTab({ id: 'tab-ssh', worktreeId: sshWt.id, ptyId: 'ssh-pty-1' })]
        },
        unifiedTabsByWorktree: {
          [localWt.id]: [
            makeUnifiedTab({
              id: 'ut-local',
              entityId: 'tab-local',
              worktreeId: localWt.id,
              groupId: 'grp-local'
            })
          ],
          [sshWt.id]: [
            makeUnifiedTab({
              id: 'ut-ssh',
              entityId: 'tab-ssh',
              worktreeId: sshWt.id,
              groupId: 'grp-ssh'
            })
          ]
        },
        groupsByWorktree: {
          [localWt.id]: [
            makeTabGroup({
              id: 'grp-local',
              worktreeId: localWt.id,
              tabOrder: ['ut-local'],
              activeTabId: 'ut-local'
            })
          ],
          [sshWt.id]: [
            makeTabGroup({
              id: 'grp-ssh',
              worktreeId: sshWt.id,
              tabOrder: ['ut-ssh'],
              activeTabId: 'ut-ssh'
            })
          ]
        },
        activeGroupIdByWorktree: { [localWt.id]: 'grp-local', [sshWt.id]: 'grp-ssh' },
        activeTabIdByWorktree: { [localWt.id]: 'tab-local', [sshWt.id]: 'tab-ssh' },
        ptyIdsByTabId: { 'tab-local': ['pty-a'], 'tab-ssh': ['ssh-pty-1'] },
        lastKnownRelayPtyIdByTabId: { 'tab-local': 'pty-a', 'tab-ssh': 'ssh-pty-1' },
        terminalLayoutsByTabId: {
          'tab-local': {
            root: { type: 'leaf', leafId: LEAF_A },
            activeLeafId: LEAF_A,
            expandedLeafId: null,
            ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
          },
          'tab-ssh': {
            root: { type: 'leaf', leafId: LEAF_SSH },
            activeLeafId: LEAF_SSH,
            expandedLeafId: null,
            ptyIdsByLeafId: { [LEAF_SSH]: 'ssh-pty-1' },
            buffersByLeafId: { [LEAF_SSH]: 'initial-ssh-buf' }
          }
        },
        workspaceSessionReady: true,
        hydrationSucceeded: true
      })

      const calls: RecordedCall[] = []
      const acknowledged = new AcknowledgedWorkspaceSessionEntries()
      let flushNow: () => Promise<void> = async () => {}
      const unsub = subscribeWorkspaceSessionHostWrites({
        store,
        api: createRecordingSessionApi(calls),
        acknowledged,
        debounceMs: 150,
        onReady: (controls) => {
          flushNow = controls.flushNow
        }
      })

      try {
        // Settle initial baseline write.
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        resetLayoutFallbackCounters()
        calls.length = 0

        // 1. Main-owned splitPane frames + 2nd/3rd pane PTY attaches + closePane + split PTY exits
        //    with unchanged activeLeafId/expandedLeafId: 0 whole_host_split, 0 keyed_write_declined, 0 IPCs.
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [
              [
                'tab-local',
                {
                  ...s.terminalLayoutsByTabId['tab-local']!,
                  root: {
                    type: 'split',
                    direction: 'vertical',
                    ratio: 0.5,
                    first: { type: 'leaf', leafId: LEAF_A },
                    second: { type: 'leaf', leafId: LEAF_B }
                  },
                  ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' }
                }
              ]
            ]
          )
        }))
        store.getState().updateTabPtyId('tab-local', 'pty-b')
        store.getState().updateTabPtyId('tab-local', 'pty-c')
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        expect(calls).toHaveLength(0)
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)

        // Closing secondary split panes keeps tab.ptyId pinned to pty-a and fires 0 whole_host_split & 0 IPCs.
        store.getState().clearTabPtyId('tab-local', 'pty-c')
        expect(store.getState().tabsByWorktree[localWt.id]?.[0]?.ptyId).toBe('pty-a')
        store.getState().clearTabPtyId('tab-local', 'pty-b')
        expect(store.getState().tabsByWorktree[localWt.id]?.[0]?.ptyId).toBe('pty-a')
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [
              [
                'tab-local',
                {
                  ...s.terminalLayoutsByTabId['tab-local']!,
                  root: { type: 'leaf', leafId: LEAF_A },
                  ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
                }
              ]
            ]
          )
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        expect(calls).toHaveLength(0)
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)

        // 2. Window-local activeLeafId change persists WindowViewRecord on the keyed path with 0 whole_host_split.
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [
              [
                'tab-local',
                {
                  ...s.terminalLayoutsByTabId['tab-local']!,
                  root: {
                    type: 'split',
                    direction: 'vertical',
                    ratio: 0.5,
                    first: { type: 'leaf', leafId: LEAF_A },
                    second: { type: 'leaf', leafId: LEAF_B }
                  },
                  activeLeafId: LEAF_B,
                  ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' }
                }
              ]
            ]
          )
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        expect(calls).toHaveLength(1)
        expect(calls[0]?.hostId).toBeUndefined()
        expect(calls[0]?.view?.panes?.['tab-local']).toEqual({
          activeLeafId: LEAF_B,
          expandedLeafId: null
        })
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)

        // 3. SSH scrollback update persists WindowViewRecord.scrollback on the keyed path with 0 whole_host_split.
        calls.length = 0
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [
              [
                'tab-ssh',
                {
                  ...s.terminalLayoutsByTabId['tab-ssh']!,
                  buffersByLeafId: { [LEAF_SSH]: 'updated-ssh-scrollback' }
                }
              ]
            ]
          )
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        expect(calls).toHaveLength(1)
        expect(calls[0]?.hostId).toBe('ssh:target-1')
        expect(calls[0]?.view?.scrollback?.[LEAF_SSH]).toEqual({
          buffer: 'updated-ssh-scrollback'
        })
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)

        // 4. Live-presence transition (last PTY exiting: 1 -> 0) still updates activeWorktreeIdsOnShutdown.
        calls.length = 0
        store.getState().clearTabPtyId('tab-local', 'pty-a')
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        expect(
          calls.some(
            (call) =>
              call.hostId === undefined &&
              Array.isArray(call.patch.fields.activeWorktreeIdsOnShutdown) &&
              !call.patch.fields.activeWorktreeIdsOnShutdown.includes(localWt.id)
          )
        ).toBe(true)
      } finally {
        unsub()
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })
  it('writes a paired-server (runtime:*) tab layout change as a per-tab entry patch matching the full layout', async () => {
    const prevOracle = process.env[LAYOUT_CACHE_ORACLE_ENV]
    process.env[LAYOUT_CACHE_ORACLE_ENV] = '1'
    try {
      const runtimeHost = 'runtime:env-1' as const
      const runtimeRepo = {
        ...TEST_REPO,
        id: 'repo-rt',
        connectionId: null,
        executionHostId: runtimeHost
      }
      const rtWt = makeWorktree({ id: 'repo-rt::/wt-0', repoId: 'repo-rt', path: '/wt-0' })
      const baseLayout: TerminalLayoutSnapshot = {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: 'rt-pty-a' }
      }
      const store = createTestStore()
      seedStore(store, {
        repos: [runtimeRepo],
        worktreesByRepo: { 'repo-rt': [rtWt] },
        activeRepoId: 'repo-rt',
        activeWorktreeId: rtWt.id,
        activeTabId: 'tab-rt',
        tabsByWorktree: {
          [rtWt.id]: [makeTab({ id: 'tab-rt', worktreeId: rtWt.id, ptyId: 'rt-pty-a' })]
        },
        activeTabIdByWorktree: { [rtWt.id]: 'tab-rt' },
        ptyIdsByTabId: { 'tab-rt': ['rt-pty-a'] },
        terminalLayoutsByTabId: { 'tab-rt': baseLayout },
        workspaceSessionReady: true,
        hydrationSucceeded: true
      })
      const calls: RecordedCall[] = []
      const acknowledged = new AcknowledgedWorkspaceSessionEntries()
      let flushNow: () => Promise<void> = async () => {}
      const unsub = subscribeWorkspaceSessionHostWrites({
        store,
        api: createRecordingSessionApi(calls),
        acknowledged,
        debounceMs: 150,
        onReady: (controls) => {
          flushNow = controls.flushNow
        }
      })
      try {
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()
        resetLayoutFallbackCounters()
        calls.length = 0
        const storedBefore = buildWorkspaceSessionPayload(store.getState())

        const splitLayout: TerminalLayoutSnapshot = {
          ...baseLayout,
          root: {
            type: 'split',
            direction: 'vertical',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_A },
            second: { type: 'leaf', leafId: LEAF_B }
          },
          activeLeafId: LEAF_B,
          ptyIdsByLeafId: { [LEAF_A]: 'rt-pty-a', [LEAF_B]: 'rt-pty-b' }
        }
        store.setState((s) => ({
          terminalLayoutsByTabId: replaceRecordEntries<TerminalLayoutSnapshot>(
            s.terminalLayoutsByTabId,
            [['tab-rt', splitLayout]]
          )
        }))
        await vi.advanceTimersByTimeAsync(200)
        await flushNow()

        // Paired servers still own their layout fields, so the keyed path sends them, not main's frame skip.
        expect(calls).toHaveLength(1)
        expect(calls[0]?.hostId).toBe(runtimeHost)
        expect(calls[0]?.patch.fields).toEqual({})
        expect(Object.keys(calls[0]!.patch.entries)).toEqual(['terminalLayoutsByTabId'])
        expect(
          applyWorkspaceSessionEntriesPatch(storedBefore, calls[0]!.patch).terminalLayoutsByTabId
        ).toEqual(buildWorkspaceSessionPayload(store.getState()).terminalLayoutsByTabId)
        expect(readLayoutFallbackCounter('renderer_save.whole_host_split')).toBe(0)
        expect(readLayoutFallbackCounter('renderer_save.keyed_write_declined')).toBe(0)
      } finally {
        unsub()
      }
    } finally {
      if (prevOracle === undefined) {
        delete process.env[LAYOUT_CACHE_ORACLE_ENV]
      } else {
        process.env[LAYOUT_CACHE_ORACLE_ENV] = prevOracle
      }
    }
  })
})
