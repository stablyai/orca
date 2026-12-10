import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import { personWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../shared/workspace/identity/teammate-view-owner-name'
import { toRemoteRuntimePtyId } from '../../shared/remote-runtime/remote-runtime-pty-id'
import {
  applyWorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatch
} from '../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { readSavedPartition } from '../runtime/terminal/surface/saved-partition-layout-cache'
import { resolveTerminalSessionWorktreeId } from '../runtime/workspaces/catalog/runtime-worktree-path-identity'
import { fenceWindowSessionEntriesPatch } from '../runtime/window-ownership/window-view-entries-fence'
import { fenceWindowViewRecordByWorkspace } from '../runtime/window-ownership/window-view-record-fence'
import { buildChangedKeysByField, isNoopWindowSessionPatch } from './window-session-patch-noop'
import { windowSessionEntriesWrite } from './window-session-entries-write'
import { withoutTeammateWorkspaces } from './window-session-write'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'

const VIEW_WS = personWorkspaceKey({
  folderWorkspaceId: 'home-1',
  botId: 'bot-1',
  accountId: 'mate'
})

function makeLeafId(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

function makeLargeSession(count: number): WorkspaceSessionState {
  const base = getDefaultPersistedState('/tmp/home').workspaceSession
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  const terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId'] = {}
  const activeTabIdByWorktree: WorkspaceSessionState['activeTabIdByWorktree'] = {}
  const lastVisitedAtByWorktreeId: Record<string, number> = {}
  for (let i = 0; i < count; i++) {
    const ws = `repo-1::/tmp/ws-${i}`
    const tabId = `tab-${i}`
    const leafId = makeLeafId(i + 1)
    tabsByWorktree[ws] = [
      {
        id: tabId,
        ptyId: null,
        worktreeId: ws,
        title: `Terminal ${i}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1000 + i
      }
    ]
    terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId },
      activeLeafId: leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    }
    activeTabIdByWorktree[ws] = tabId
    lastVisitedAtByWorktreeId[ws] = 1000 + i
  }
  return {
    ...base,
    tabsByWorktree,
    terminalLayoutsByTabId,
    activeTabIdByWorktree,
    lastVisitedAtByWorktreeId
  }
}

describe('scoped patchWindowSession parity and regression invariants', () => {
  it('windowSessionEntriesWrite matches full withoutTeammateWorkspaces across clean and teammate-tainted patches and skips rescanning untouched keys', () => {
    const stored = makeLargeSession(40)
    const ws0 = 'repo-1::/tmp/ws-0'
    const ws1 = 'repo-1::/tmp/ws-1'
    const cleanPatch: WorkspaceSessionEntriesPatch = {
      fields: {},
      entries: {
        activeTabIdByWorktree: { set: { [ws0]: 'tab-0-next' }, remove: [] },
        lastVisitedAtByWorktreeId: { set: { [ws0]: 9999 }, remove: [] }
      }
    }

    const first = windowSessionEntriesWrite(LOCAL_EXECUTION_HOST_ID, cleanPatch, stored)
    expect(first).not.toBeNull()
    expect(first!.stripped).toBe(false)
    expect(first!.patch).toEqual(
      withoutTeammateWorkspaces(applyWorkspaceSessionEntriesPatch(stored, cleanPatch), stored)
    )

    // After warm-up, updating one key in the derived map must not re-read untouched keys.
    let untouchedReads = 0
    const nextStored: WorkspaceSessionState = {
      ...stored,
      activeTabIdByWorktree: first!.patch.activeTabIdByWorktree!,
      lastVisitedAtByWorktreeId: first!.patch.lastVisitedAtByWorktreeId!
    }
    const origDesc = Object.getOwnPropertyDescriptor(nextStored.activeTabIdByWorktree, ws1)!
    Object.defineProperty(nextStored.activeTabIdByWorktree, ws1, {
      enumerable: true,
      configurable: true,
      get() {
        untouchedReads += 1
        return origDesc.value
      }
    })
    const secondPatch: WorkspaceSessionEntriesPatch = {
      fields: {},
      entries: {
        activeTabIdByWorktree: { set: { [ws0]: 'tab-0-next-2' }, remove: [] }
      }
    }
    const second = windowSessionEntriesWrite(LOCAL_EXECUTION_HOST_ID, secondPatch, nextStored)
    // applyWorkspaceSessionEntriesPatch shallow-copies once (1 read); withoutTeammateWorkspaces would scan again (>= 2).
    expect(untouchedReads).toBe(1)
    expect(second!.patch).toEqual(
      withoutTeammateWorkspaces(
        applyWorkspaceSessionEntriesPatch(nextStored, secondPatch),
        nextStored
      )
    )

    // Teammate-tainted entries patches must strip identically to full withoutTeammateWorkspaces.
    const teammatePatches: WorkspaceSessionEntriesPatch[] = [
      {
        fields: {},
        entries: {
          activeTabIdByWorktree: { set: { [VIEW_WS]: 'view-tab', [ws0]: 'tab-0' }, remove: [] }
        }
      },
      {
        fields: {},
        entries: {
          tabsByWorktree: {
            set: {
              [ws0]: [
                ...stored.tabsByWorktree[ws0]!,
                {
                  id: 'leaked-tab',
                  ptyId: toRemoteRuntimePtyId(teammateViewHostId(VIEW_WS), 'pty-1'),
                  worktreeId: ws0,
                  title: 'Leaked',
                  customTitle: null,
                  color: null,
                  sortOrder: 1,
                  createdAt: 2000
                }
              ]
            },
            remove: []
          }
        }
      },
      {
        fields: { activeWorktreeId: VIEW_WS },
        entries: {}
      },
      {
        fields: {},
        entries: {
          pairedTerminalTabCloseIntentsByEnvironment: {
            set: {
              [teammateViewOwner(VIEW_WS)]: [
                { hostTabIds: ['t1'], worktreeId: VIEW_WS, closedAt: 1 }
              ]
            },
            remove: []
          }
        }
      }
    ]
    for (const tainted of teammatePatches) {
      const actual = windowSessionEntriesWrite(LOCAL_EXECUTION_HOST_ID, tainted, stored)
      const expected = withoutTeammateWorkspaces(
        applyWorkspaceSessionEntriesPatch(stored, tainted),
        stored
      )
      expect(actual!.patch).toEqual(expected)
    }
  })

  it('isNoopWindowSessionPatch with changedKeysByField matches full comparison and skips untouched keys', () => {
    const stored = makeLargeSession(30)
    const ws0 = 'repo-1::/tmp/ws-0'
    const ws1 = 'repo-1::/tmp/ws-1'
    let untouchedReads = 0
    const nextMap = { ...stored.activeTabIdByWorktree }
    const orig = Object.getOwnPropertyDescriptor(stored.activeTabIdByWorktree, ws1)!
    Object.defineProperty(stored.activeTabIdByWorktree, ws1, {
      enumerable: true,
      configurable: true,
      get() {
        untouchedReads += 1
        return orig.value
      }
    })
    const changed = new Map<string, Set<string>>([['activeTabIdByWorktree', new Set([ws0])]])
    expect(isNoopWindowSessionPatch(stored, { activeTabIdByWorktree: nextMap }, changed)).toBe(true)
    expect(untouchedReads).toBe(0)

    const mutatedMap = { ...nextMap, [ws0]: 'different-tab' }
    expect(isNoopWindowSessionPatch(stored, { activeTabIdByWorktree: mutatedMap }, changed)).toBe(
      false
    )
    expect(untouchedReads).toBe(0)
  })

  it('buildChangedKeysByField scoped no-op answer matches the full comparison over randomized entries patches and main-side touched rewrites', () => {
    let seed = 0x9e3779b9
    const rand = (n: number): number => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0
      return seed % n
    }
    const fields = ['activeTabIdByWorktree', 'lastVisitedAtByWorktreeId'] as const
    let noops = 0
    let writes = 0
    for (let iter = 0; iter < 400; iter++) {
      const stored = makeLargeSession(12)
      const recordOf = (session: object, field: string): Record<string, unknown> =>
        (Reflect.get(session, field) as Record<string, unknown> | undefined) ?? {}
      const entries: WorkspaceSessionEntriesPatch = { fields: {}, entries: {} }
      for (const field of fields) {
        if (rand(3) === 0) {
          continue
        }
        const set: Record<string, unknown> = {}
        const remove: string[] = []
        for (let k = rand(4); k > 0; k--) {
          const key = `repo-1::/tmp/ws-${rand(16)}`
          const roll = rand(3)
          if (roll === 0) {
            remove.push(key)
          } else {
            // Half the sets resend the stored value, so whole patches can still be no-ops.
            set[key] = roll === 1 ? recordOf(stored, field)[key] : `v-${rand(5)}`
          }
        }
        entries.entries[field] = { set, remove }
      }
      const save = applyWorkspaceSessionEntriesPatch(stored, entries)
      const touched = new Map<string, Set<string> | null>()
      if (rand(2) === 0) {
        const field = fields[rand(fields.length)]!
        const key = `repo-1::/tmp/ws-${rand(16)}`
        const next = {
          ...(Object.hasOwn(save, field) ? recordOf(save, field) : recordOf(stored, field))
        }
        if (rand(2) === 0) {
          delete next[key]
        } else {
          next[key] = `main-${rand(3)}`
        }
        Reflect.set(save, field, next)
        touched.set(field, rand(5) === 0 ? null : new Set([key]))
      }
      const changed = buildChangedKeysByField(entries, save, touched)
      const full = isNoopWindowSessionPatch(stored, save)
      expect(isNoopWindowSessionPatch(stored, save, changed)).toBe(full)
      if (full) {
        noops++
      } else {
        writes++
      }
    }
    // Both answers must actually occur, or the parity above proves nothing.
    expect(noops).toBeGreaterThan(20)
    expect(writes).toBeGreaterThan(20)
  })

  it('fencing entries and view records with warm cacheOwner matches cold recompute and skips full stored scans', () => {
    const stored = makeLargeSession(30)
    const ws0 = 'repo-1::/tmp/ws-0'
    const wsForeign = 'repo-1::/tmp/ws-5'
    const foreignIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, wsForeign)
    const ownerOf = (ws: string) => (ws === foreignIdentity ? 'window-2' : MAIN_WINDOW_KEY)
    const cacheOwner = {}
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      readSavedPartition(LOCAL_EXECUTION_HOST_ID, stored, cacheOwner)
    }

    const entriesPatch: WorkspaceSessionEntriesPatch = {
      fields: {},
      entries: {
        localOnlyScrollbackByTabId: {
          set: { 'tab-0': 'owned-sb', 'tab-5': 'foreign-sb', 'tab-new': 'incoming-sb' },
          remove: ['tab-5']
        },
        tabsByWorktree: {
          set: {
            [ws0]: [
              ...stored.tabsByWorktree[ws0]!,
              {
                id: 'tab-new',
                ptyId: null,
                worktreeId: ws0,
                title: 'New',
                customTitle: null,
                color: null,
                sortOrder: 1,
                createdAt: 2000
              }
            ]
          },
          remove: []
        }
      }
    }
    const warmEntries = fenceWindowSessionEntriesPatch(
      stored,
      entriesPatch,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true,
      undefined,
      cacheOwner
    )
    const coldEntries = fenceWindowSessionEntriesPatch(
      stored,
      entriesPatch,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true,
      undefined,
      null
    )
    expect(warmEntries).toEqual(coldEntries)
    expect(warmEntries.entriesPatch.entries.localOnlyScrollbackByTabId?.set).toEqual({
      'tab-0': 'owned-sb',
      'tab-new': 'incoming-sb'
    })

    const viewRecord = {
      workspaces: [ws0],
      panes: {
        'tab-0': { activeLeafId: makeLeafId(1), expandedLeafId: null },
        'tab-5': { activeLeafId: makeLeafId(6), expandedLeafId: null }
      },
      scrollback: {
        [makeLeafId(1)]: { buffer: 'sb-0' },
        [makeLeafId(6)]: { buffer: 'sb-5' }
      }
    }
    let ownerChecks = 0
    const countingOwnerOf = (ws: string) => {
      ownerChecks += 1
      return ownerOf(ws)
    }
    const warmView = fenceWindowViewRecordByWorkspace(
      stored,
      viewRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      countingOwnerOf,
      true,
      cacheOwner
    )
    const warmChecks = ownerChecks
    const coldView = fenceWindowViewRecordByWorkspace(
      stored,
      viewRecord,
      LOCAL_EXECUTION_HOST_ID,
      MAIN_WINDOW_KEY,
      ownerOf,
      true,
      null
    )
    expect(warmView).toEqual(coldView)
    expect(warmView?.panes).toEqual({
      'tab-0': { activeLeafId: makeLeafId(1), expandedLeafId: null }
    })
    expect(warmView?.scrollback).toEqual({ [makeLeafId(1)]: { buffer: 'sb-0' } })
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      // Must NOT scan all 30 workspaces in stored via workspaceKeys(stored).
      expect(warmChecks).toBeLessThan(10)
    }
  })

  it('resolveTerminalSessionWorktreeId preserves exact alias resolution and ambiguity detection across per-map updates', () => {
    const base = makeLargeSession(5)
    const exactId = 'repo-1::/tmp/ws-0'
    expect(resolveTerminalSessionWorktreeId(base, exactId)).toBe(exactId)
    expect(resolveTerminalSessionWorktreeId(base, 'repo-1::/tmp/missing')).toBe(
      'repo-1::/tmp/missing'
    )

    // Conflicting Windows path spellings in two different maps must still resolve to null (ambiguous).
    const crossMapConflict: WorkspaceSessionState = {
      ...base,
      tabsByWorktree: { ...base.tabsByWorktree, 'repo-w::C:/Repo/App': [] },
      activeTabIdByWorktree: { ...base.activeTabIdByWorktree, 'repo-w::C:\\Repo\\App': 't1' }
    }
    expect(resolveTerminalSessionWorktreeId(crossMapConflict, 'repo-w::C:/Repo/App')).toBeNull()

    // Same spelling across maps resolves cleanly.
    const consistentWin: WorkspaceSessionState = {
      ...base,
      tabsByWorktree: { ...base.tabsByWorktree, 'repo-w::C:/Repo/App': [] },
      activeTabIdByWorktree: { ...base.activeTabIdByWorktree, 'repo-w::C:/Repo/App': 't1' }
    }
    expect(resolveTerminalSessionWorktreeId(consistentWin, 'repo-w::C:\\Repo\\App')).toBe(
      'repo-w::C:/Repo/App'
    )
  })
})
