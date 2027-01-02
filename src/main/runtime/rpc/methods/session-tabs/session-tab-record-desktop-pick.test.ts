import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ClientSessionTabSelectionStore,
  nextExplicitPickSeq
} from '../../../client/navigation/client-session-tab-selection'
import { normalizePersistedMobileClientTabSelections } from '../../../client/navigation/client-session-tab-selection-persistence'
import type { RpcContext } from '../../core'
import {
  SESSION_TAB_PHONE_PICK_METHOD,
  SESSION_TAB_RECORD_DESKTOP_PICK_METHOD
} from './session-tab-phone-pick-method'

const BOT_WORKTREE = 'folder:bot-home-1'
const OTHER_WORKTREE = 'folder:other-project'
const PERSON_WORKTREE = 'person:bot-home-1:acc-teammate'
const TAB_A = 'agent-session:chat-a'
const TAB_B = 'agent-session:chat-b'
const TAB_TERM = 'term-1'

const snapshot: RuntimeMobileSessionTabsResult = {
  worktree: BOT_WORKTREE,
  publicationEpoch: 'epoch-1',
  snapshotVersion: 1,
  activeGroupId: 'g1',
  activeTabId: TAB_A,
  activeTabType: 'agent-session',
  tabGroups: [{ id: 'g1', tabOrder: [TAB_A, TAB_B, TAB_TERM], activeTabId: TAB_A }],
  tabs: [
    {
      type: 'agent-session',
      id: TAB_A,
      sessionId: 'chat-a',
      title: 'Home Chat',
      agent: 'claude',
      isActive: true
    },
    {
      type: 'agent-session',
      id: TAB_B,
      sessionId: 'chat-b',
      title: 'Side chat B',
      agent: 'claude',
      isActive: false
    },
    {
      type: 'terminal',
      id: TAB_TERM,
      parentTabId: TAB_TERM,
      leafId: 'leaf-1',
      title: 'Shell',
      status: 'pending-handle',
      terminal: null,
      isActive: false
    }
  ]
}

function makeRuntime(store: ClientSessionTabSelectionStore) {
  return {
    parts: {
      catalog: {
        getExplicitSessionWorktreeIdSelector: (s: string) => s.replace(/^id:/, ''),
        resolveWorkspaceSelector: async (s: string) => ({ id: s.replace(/^id:/, '') })
      },
      host: {
        store: { getBots: () => [{ id: 'bot-1', folderWorkspaceId: 'bot-home-1' }] },
        botShareDevices: { isOwnerMobileDevice: (id: string) => id === 'phone-1' }
      },
      tabs: {
        mobileSessionTabsByWorktree: new Map([[BOT_WORKTREE, snapshot]]),
        clientSessionTabSelections: store
      }
    }
  }
}

describe('session.tabs.recordDesktopPick', () => {
  it('refuses mobile, teammate, person-workspace, and non-bot callers', async () => {
    const store = new ClientSessionTabSelectionStore()
    const runtime = makeRuntime(store)
    const call = (worktree: string, ctx: Record<string, unknown>) =>
      SESSION_TAB_RECORD_DESKTOP_PICK_METHOD.handler(
        SESSION_TAB_RECORD_DESKTOP_PICK_METHOD.params!.parse({ worktree }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime and caller metadata.
        { runtime, ...ctx } as unknown as RpcContext
      )

    expect(await call(`id:${BOT_WORKTREE}`, { clientKind: 'mobile' })).toBe(false)
    expect(await call(`id:${BOT_WORKTREE}`, { callerScope: { kind: 'bot-share' } })).toBe(false)
    expect(await call(`id:${PERSON_WORKTREE}`, { clientKind: 'desktop' })).toBe(false)
    expect(await call(`id:${OTHER_WORKTREE}`, { clientKind: 'desktop' })).toBe(false)
    expect(store.serialize()).toEqual({})
  })

  it('persists desktop non-chat baseline on the host clock, blocks older phone B, and allows newer phone picks', async () => {
    const store = new ClientSessionTabSelectionStore()
    const runtime = makeRuntime(store)
    const record = (worktree: string, pairedDeviceId?: string) =>
      SESSION_TAB_RECORD_DESKTOP_PICK_METHOD.handler(
        SESSION_TAB_RECORD_DESKTOP_PICK_METHOD.params!.parse({ worktree }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime, pairedDeviceId, and clientKind.
        { runtime, pairedDeviceId, clientKind: 'desktop' } as unknown as RpcContext
      )
    const phonePick = (targetStore: ClientSessionTabSelectionStore, pairedDeviceId?: string) =>
      SESSION_TAB_PHONE_PICK_METHOD.handler(
        SESSION_TAB_PHONE_PICK_METHOD.params!.parse({
          worktree: `id:${BOT_WORKTREE}`,
          activeTabId: TAB_TERM
        }),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only runtime, pairedDeviceId, and clientKind.
        {
          runtime: makeRuntime(targetStore),
          pairedDeviceId,
          clientKind: 'desktop'
        } as unknown as RpcContext
      )

    vi.useFakeTimers()
    try {
      vi.setSystemTime(5000)
      store.activate(snapshot, 'phone-1', TAB_B, { selectedAt: 5000, seq: nextExplicitPickSeq() })
      expect(await phonePick(store)).toMatchObject({ tabId: TAB_B, selectedAt: 5000 })

      // Desktop picks non-chat tab at t=6000 (both host desktop and paired desktop).
      vi.setSystemTime(6000)
      expect(await record(`id:${BOT_WORKTREE}`)).toBe(true)
      expect(await record(`id:${BOT_WORKTREE}`, 'desktop-1')).toBe(true)
      expect(await phonePick(store)).toBeNull()
      expect(await phonePick(store, 'desktop-1')).toBeNull()

      // Phone selection stays untouched (device isolation).
      expect(store.serialize()['phone-1']?.[BOT_WORKTREE]).toMatchObject({
        activeTabId: TAB_B,
        selectedAt: 5000
      })

      // Persists across renderer/host restart without losing the 6000ms baseline.
      const restarted = new ClientSessionTabSelectionStore()
      restarted.hydrate(normalizePersistedMobileClientTabSelections(store.serialize()))
      expect(await phonePick(restarted)).toBeNull()
      expect(await phonePick(restarted, 'desktop-1')).toBeNull()

      // A newer phone pick after 6000ms is still offered.
      store.activate(snapshot, 'phone-1', TAB_B, { selectedAt: 7000, seq: nextExplicitPickSeq() })
      expect(await phonePick(store)).toMatchObject({ tabId: TAB_B, selectedAt: 7000 })

      // Workspace isolation: other bot worktree is unaffected.
      expect(store.serialize()['desktop-1']?.[OTHER_WORKTREE]).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
