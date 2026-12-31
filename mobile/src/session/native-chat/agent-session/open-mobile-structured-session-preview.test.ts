import { createElement, useEffect, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../../test-support/mount-fixture'
import { mobileNativeChatScopeKey } from '../conversation/mobile-native-chat-scope-key'
import {
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText
} from '../composer/drafts/mobile-native-chat-draft-store'
import {
  moveReopenedMobileNativeChatDrafts,
  recordMobileNativeChatTabSessions
} from '../composer/drafts/mobile-native-chat-draft-persistence'
import { mobileStructuredSendDelivery } from '../composer/delivery/mobile-structured-send-delivery'
import type { MobileSessionTab } from '../../tabs/mobile-session-tabs'
import {
  reconcilePreviewChatTab,
  withoutPreviewChatTab,
  type PreviewChatTab
} from '../../tabs/preview-chat-tab'
import { keepChatsHostCannotRead } from '../../tabs/session-tab-snapshot-gate'
import { useMobilePreviewChatTab } from '../../tabs/use-mobile-preview-chat-tab'
import { useMobileSessionCloseActions } from '../../tabs/use-mobile-session-close-actions'
import { useMobileStructuredSessionOpening } from '../../use-mobile-structured-session-opening'
import { openMobileStructuredSession } from './open-mobile-structured-session'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: '', action: null })
}))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerError: () => {} }))
vi.mock('../../../navigation/workspace-route-handoff', () => ({
  useWorkspaceRouteHandoff: () => ({ push: () => {}, replace: () => {}, dismissTo: () => {} })
}))

const WORKTREE_ID = 'folder:bot-home-1'
const LOOK_SESSION_ID = 'look-session-1'
const HOME_SESSION_ID = 'home-session-1'

function makeChatTab(
  id: string,
  sessionId: string,
  title: string,
  isActive = false
): PreviewChatTab {
  return {
    type: 'agent-session',
    id,
    sessionId,
    agent: 'claude',
    title,
    isActive
  }
}

describe('openMobileStructuredSession background preview (#96700)', () => {
  it('opens a tabless Look around preview on a capable host without activating or creating a desktop tab', async () => {
    const calls: { method: string; params: unknown }[] = []
    const client = createFakeRpcClient()
    client.sendRequest = async (method, params) => {
      calls.push({ method, params })
      if (method === 'orchestration.partyLocation') {
        return {
          id: 'loc',
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID }
          }
        }
      }
      if (method === 'session.tabs.list') {
        return {
          id: 'tabs',
          ok: true,
          result: {
            tabs: [
              {
                type: 'agent-session',
                id: `agent-session:${HOME_SESSION_ID}`,
                sessionId: HOME_SESSION_ID,
                agent: 'claude'
              }
            ]
          }
        }
      }
      if (method === 'agentSession.reveal') {
        return {
          id: 'reveal',
          ok: true,
          result: {
            ok: true,
            sessionId: LOOK_SESSION_ID,
            workspaceId: WORKTREE_ID,
            agent: 'claude',
            readable: true,
            tabless: true,
            title: 'Look around'
          }
        }
      }
      throw new Error(`unexpected method: ${method}`)
    }

    const result = await openMobileStructuredSession({
      client,
      source: { kind: 'notification', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID },
      current: () => true,
      backgroundPreview: true
    })

    expect(result).toEqual({
      kind: 'opened',
      target: {
        sessionId: LOOK_SESSION_ID,
        worktreeId: WORKTREE_ID,
        agent: 'claude'
      },
      tab: {
        id: `agent-session:${LOOK_SESSION_ID}`,
        sessionId: LOOK_SESSION_ID,
        agent: 'claude',
        title: 'Look around',
        tabless: true
      }
    })
    expect(calls.find((call) => call.method === 'agentSession.reveal')?.params).toEqual({
      sessionId: LOOK_SESSION_ID,
      navigation: 'caller',
      backgroundPreview: true
    })
    expect(calls.some((call) => call.method === 'session.tabs.activate')).toBe(false)
  })

  it('probes host capabilities before sending backgroundPreview when status is still pending', async () => {
    const calls: { method: string; params: unknown }[] = []
    const client = createFakeRpcClient()
    client.sendRequest = async (method, params) => {
      calls.push({ method, params })
      if (method === 'status.get') {
        return {
          id: 'status',
          ok: true,
          result: {
            runtimeId: 'new-host',
            capabilities: [AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY]
          }
        }
      }
      if (method === 'orchestration.partyLocation') {
        return {
          id: 'loc',
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID }
          }
        }
      }
      if (method === 'session.tabs.list') {
        return { id: 'tabs', ok: true, result: { tabs: [] } }
      }
      if (method === 'agentSession.reveal') {
        return {
          id: 'reveal',
          ok: true,
          result: {
            ok: true,
            sessionId: LOOK_SESSION_ID,
            workspaceId: WORKTREE_ID,
            agent: 'claude',
            readable: true,
            tabless: true,
            title: 'Look around'
          }
        }
      }
      throw new Error(`unexpected method: ${method}`)
    }

    const result = await openMobileStructuredSession({
      client,
      source: { kind: 'notification', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID },
      current: () => true,
      backgroundPreview: 'probe'
    })

    expect(result).toMatchObject({
      kind: 'opened',
      tab: { id: `agent-session:${LOOK_SESSION_ID}`, title: 'Look around', tabless: true }
    })
    expect(calls.find((call) => call.method === 'agentSession.reveal')?.params).toEqual({
      sessionId: LOOK_SESSION_ID,
      navigation: 'caller',
      backgroundPreview: true
    })
  })

  it('omits backgroundPreview on an older host without the capability and still opens normally', async () => {
    const calls: { method: string; params: unknown }[] = []
    let revealed = false
    const client = createFakeRpcClient()
    client.sendRequest = async (method, params) => {
      calls.push({ method, params })
      if (method === 'status.get') {
        return {
          id: 'status',
          ok: true,
          result: {
            runtimeId: 'legacy-host',
            capabilities: ['agent-session.structured.reveal.v1']
          }
        }
      }
      if (method === 'orchestration.partyLocation') {
        return {
          id: 'loc',
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID }
          }
        }
      }
      if (method === 'session.tabs.list') {
        return {
          id: 'tabs',
          ok: true,
          result: {
            tabs: revealed
              ? [
                  {
                    type: 'agent-session',
                    id: `agent-session:${LOOK_SESSION_ID}`,
                    sessionId: LOOK_SESSION_ID,
                    agent: 'claude'
                  }
                ]
              : []
          }
        }
      }
      if (method === 'agentSession.reveal') {
        if (typeof params === 'object' && params !== null && 'backgroundPreview' in params) {
          return {
            id: 'reveal',
            ok: false,
            error: { code: 'invalid_argument', message: 'Unrecognized key: backgroundPreview' }
          }
        }
        revealed = true
        return {
          id: 'reveal',
          ok: true,
          result: {
            ok: true,
            sessionId: LOOK_SESSION_ID,
            workspaceId: WORKTREE_ID,
            agent: 'claude',
            readable: true
          }
        }
      }
      if (method === 'session.tabs.activate') {
        return { id: 'activate', ok: true, result: { tabs: [] } }
      }
      throw new Error(`unexpected method: ${method}`)
    }

    const result = await openMobileStructuredSession({
      client,
      source: { kind: 'notification', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID },
      current: () => true,
      backgroundPreview: 'probe'
    })

    expect(result).toEqual({
      kind: 'opened',
      target: {
        sessionId: LOOK_SESSION_ID,
        worktreeId: WORKTREE_ID,
        agent: 'claude'
      },
      tab: {
        id: `agent-session:${LOOK_SESSION_ID}`,
        sessionId: LOOK_SESSION_ID,
        agent: 'claude'
      }
    })
    expect(calls.find((call) => call.method === 'agentSession.reveal')?.params).toEqual({
      sessionId: LOOK_SESSION_ID,
      navigation: 'caller'
    })
    expect(calls.some((call) => call.method === 'session.tabs.activate')).toBe(true)
  })

  it('activates an already-open desktop tab directly without calling agentSession.reveal', async () => {
    const calls: { method: string; params: unknown }[] = []
    const client = createFakeRpcClient()
    client.sendRequest = async (method, params) => {
      calls.push({ method, params })
      if (method === 'orchestration.partyLocation') {
        return {
          id: 'loc',
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: HOME_SESSION_ID, worktreeId: WORKTREE_ID }
          }
        }
      }
      if (method === 'session.tabs.activate') {
        return { id: 'activate', ok: true, result: { tabs: [] } }
      }
      throw new Error(`unexpected method: ${method}`)
    }

    const result = await openMobileStructuredSession({
      client,
      source: { kind: 'notification', sessionId: HOME_SESSION_ID, worktreeId: WORKTREE_ID },
      current: () => true,
      inventory: {
        worktreeId: WORKTREE_ID,
        tabs: [
          {
            id: `agent-session:${HOME_SESSION_ID}`,
            sessionId: HOME_SESSION_ID,
            agent: 'claude'
          }
        ]
      },
      backgroundPreview: true
    })

    expect(result).toEqual({
      kind: 'opened',
      target: { sessionId: HOME_SESSION_ID, worktreeId: WORKTREE_ID, agent: 'claude' },
      tab: {
        id: `agent-session:${HOME_SESSION_ID}`,
        sessionId: HOME_SESSION_ID,
        agent: 'claude'
      }
    })
    expect(calls.some((call) => call.method === 'agentSession.reveal')).toBe(false)
    expect(calls.some((call) => call.method === 'session.tabs.activate')).toBe(true)
  })
})

describe('reconcilePreviewChatTab', () => {
  const home = makeChatTab(`agent-session:${HOME_SESSION_ID}`, HOME_SESSION_ID, 'Home Chat', true)
  const preview = makeChatTab(`agent-session:${LOOK_SESSION_ID}`, LOOK_SESSION_ID, 'Look around')

  it('keeps the preview visible across host snapshots while active and excludes it from persisted tabs', () => {
    const reconciled = reconcilePreviewChatTab({
      preview,
      hostTabs: [home],
      followsHost: false,
      activeTabId: preview.id,
      selectedTabId: preview.id,
      pendingTabId: null
    })

    expect(reconciled.preview).toEqual(preview)
    expect(reconciled.migratedTabId).toBeNull()
    expect(reconciled.tabs.map((t) => t.id)).toEqual([home.id, preview.id])
    expect(withoutPreviewChatTab(reconciled.tabs, reconciled.preview?.id).map((t) => t.id)).toEqual(
      [home.id]
    )
  })

  it('hands off seamlessly once the host promotes the Look around run to a real tab', () => {
    const promoted: MobileSessionTab = makeChatTab(
      'agent-chat-tab-v1-promoted',
      LOOK_SESSION_ID,
      'Look around'
    )
    const reconciled = reconcilePreviewChatTab({
      preview,
      hostTabs: [home, promoted],
      followsHost: false,
      activeTabId: preview.id,
      selectedTabId: preview.id,
      pendingTabId: preview.id
    })

    expect(reconciled.preview).toBeNull()
    expect(reconciled.migratedTabId).toBe(promoted.id)
    expect(reconciled.tabs.map((t) => t.id)).toEqual([home.id, promoted.id])
  })

  it('drops the preview once the user switches away or the host forces navigation', () => {
    const switchedAway = reconcilePreviewChatTab({
      preview,
      hostTabs: [home],
      followsHost: false,
      activeTabId: home.id,
      selectedTabId: home.id,
      pendingTabId: null
    })
    expect(switchedAway).toEqual({ preview: null, tabs: [home], migratedTabId: null })

    const followed = reconcilePreviewChatTab({
      preview,
      hostTabs: [home],
      followsHost: true,
      activeTabId: preview.id,
      selectedTabId: preview.id,
      pendingTabId: preview.id
    })
    expect(followed).toEqual({ preview: null, tabs: [home], migratedTabId: null })
  })

  it('keeps preview ownership across agentSessionsUnverifiable snapshots without duplicating the row', () => {
    const terminal: MobileSessionTab = {
      type: 'terminal',
      id: 'term-1',
      title: 'Shell',
      terminal: 'pty-1',
      isActive: false
    }
    const unverifiableTabs: MobileSessionTab[] = [terminal]
    const unverifiableHostSnapshot = {
      tabs: unverifiableTabs,
      publicationEpoch: 'epoch-1',
      snapshotVersion: 2,
      agentSessionsUnverifiable: true as const
    }
    // keepChatsHostCannotRead retains the phone-local preview row when the host cannot read chats.
    const kept = keepChatsHostCannotRead(unverifiableHostSnapshot, [home, preview])
    expect(kept.map((t) => t.id)).toContain(preview.id)

    const afterUnverifiable = reconcilePreviewChatTab({
      preview,
      hostTabs: kept,
      listedHostTabs: unverifiableHostSnapshot.tabs,
      followsHost: false,
      activeTabId: preview.id,
      selectedTabId: preview.id,
      pendingTabId: null
    })
    expect(afterUnverifiable.preview).toEqual(preview)
    expect(afterUnverifiable.migratedTabId).toBeNull()
    expect(afterUnverifiable.tabs.filter((t) => t.id === preview.id)).toHaveLength(1)

    // Subsequent authoritative snapshot omitting the session keeps the preview alive while active.
    const afterAuthoritative = reconcilePreviewChatTab({
      preview: afterUnverifiable.preview,
      hostTabs: [home],
      listedHostTabs: [home],
      followsHost: false,
      activeTabId: preview.id,
      selectedTabId: preview.id,
      pendingTabId: null
    })
    expect(afterAuthoritative.preview).toEqual(preview)
    expect(afterAuthoritative.tabs.map((t) => t.id)).toEqual([home.id, preview.id])

    // Once the host actually publishes the session in result.tabs, clear preview and migrate selection.
    const promoted = makeChatTab('agent-chat-tab-v1-promoted', LOOK_SESSION_ID, 'Look around')
    const afterPromoted = reconcilePreviewChatTab({
      preview: afterAuthoritative.preview,
      hostTabs: [home, promoted],
      listedHostTabs: [home, promoted],
      followsHost: false,
      activeTabId: preview.id,
      selectedTabId: preview.id,
      pendingTabId: preview.id
    })
    expect(afterPromoted.preview).toBeNull()
    expect(afterPromoted.migratedTabId).toBe(promoted.id)
    expect(afterPromoted.tabs.map((t) => t.id)).toEqual([home.id, promoted.id])
  })
})

describe('preview lifecycle hooks and error delivery (#96700 review fixes)', () => {
  let renderer: ReactTestRenderer | undefined

  afterEach(() => {
    if (renderer) {
      act(() => renderer?.unmount())
      renderer = undefined
    }
  })

  it('retires unsent draft text and marks closedHere when explicitly closing a preview without calling host close', async () => {
    const hostId = 'host-draft-close'
    const home = makeChatTab(`agent-session:${HOME_SESSION_ID}`, HOME_SESSION_ID, 'Home Chat', true)
    const preview = makeChatTab(`agent-session:${LOOK_SESSION_ID}`, LOOK_SESSION_ID, 'Look around')
    const calls: string[] = []
    const client = createFakeRpcClient()
    client.sendRequest = async (method) => {
      calls.push(method)
      throw new Error(`unexpected host RPC: ${method}`)
    }
    const switched: MobileSessionTab[] = []
    let handleClose!: ReturnType<typeof useMobileSessionCloseActions>['handleCloseSessionTab']
    let openPreview!: ReturnType<typeof useMobilePreviewChatTab>['openPreviewChatTab']
    let previewIdRef!: ReturnType<typeof useMobilePreviewChatTab>['previewChatTabIdRef']

    const Harness = (): null => {
      const [tabs, setTabs] = useState<MobileSessionTab[]>([home])
      const [activeId, setActiveId] = useState<string | null>(home.id)
      const tabsRef = useRef(tabs)
      const activeIdRef = useRef(activeId)
      const selectedIdRef = useRef<string | null>(home.id)
      const activeTypeRef = useRef(null)
      const pendingSelectionRef = useRef(null)
      useEffect(() => {
        tabsRef.current = tabs
        activeIdRef.current = activeId
      })
      const appScopeRef = useRef(
        mountFixture<Parameters<typeof useMobilePreviewChatTab>[2]['current']>({
          tabState: {
            sessionTabsRef: tabsRef,
            setSessionTabs: setTabs,
            activeSessionTabIdRef: activeIdRef,
            selectedSessionTabIdRef: selectedIdRef
          },
          selection: { pendingSelectionRef }
        })
      )
      const previewHook = useMobilePreviewChatTab(hostId, WORKTREE_ID, appScopeRef)
      const closeScope = mountFixture<Parameters<typeof useMobileSessionCloseActions>[0]>({
        route: { hostId, worktreeId: WORKTREE_ID },
        connection: { client },
        terminalState: {},
        tabState: {
          setSessionTabs: setTabs,
          sessionTabsRef: tabsRef,
          closedTabTombstonesRef: useRef(new Map()),
          setActiveHandle: () => {},
          setActiveSessionTabId: setActiveId,
          activeSessionTabIdRef: activeIdRef,
          selectedSessionTabIdRef: selectedIdRef
        },
        documents: {
          setFileDocs: () => {},
          setMarkdownDocs: () => {}
        },
        tabApplication: {
          orphanedMarkdownTabIdsRef: useRef(new Set()),
          ...previewHook
        },
        tabReconciliation: {
          forgetLastSessionTab: () => {},
          fetchSessionTabs: async () => {}
        },
        sheets: { renameTarget: null, setRenameTarget: () => {} },
        streams: { terminalRefs: useRef(new Map()) },
        selection: {
          activeHandleRef: useRef(null),
          activeSessionTabTypeRef: activeTypeRef,
          pendingSelectionRef,
          pendingBrowserFocusPageIdRef: useRef(null),
          switchSessionTabRef: useRef(null)
        },
        feedback: { scheduleDelayedAction: () => {}, showToast: () => true },
        subscriptions: { unsubscribeTerminal: () => {} },
        terminalSubscriber: { subscribeToTerminal: () => true },
        terminalList: { fetchTerminals: async () => true },
        tabSwitching: {
          switchSessionTab: (next: MobileSessionTab) => {
            switched.push(next)
            activeIdRef.current = next.id
            setActiveId(next.id)
          }
        }
      })
      const closeActions = useMobileSessionCloseActions(closeScope)
      handleClose = closeActions.handleCloseSessionTab
      openPreview = previewHook.openPreviewChatTab
      previewIdRef = previewHook.previewChatTabIdRef
      return null
    }

    const queryClient = new QueryClient()
    act(() => {
      renderer = create(
        createElement(QueryClientProvider, { client: queryClient }, createElement(Harness))
      )
    })

    act(() => {
      openPreview(preview)
    })
    expect(previewIdRef.current).toBe(preview.id)

    const draftScope = mobileNativeChatScopeKey(hostId, WORKTREE_ID, preview.id)
    expect(draftScope).not.toBeNull()
    recordMobileNativeChatTabSessions(hostId, WORKTREE_ID, [home, preview])
    editMobileNativeChatDraft(draftScope!, 'Unsent preview draft')
    expect(readMobileNativeChatDraftText(draftScope!)).toBe('Unsent preview draft')

    let closed = false
    await act(async () => {
      closed = await handleClose(preview)
    })
    expect(closed).toBe(true)
    expect(calls).toEqual([])
    expect(previewIdRef.current).toBeNull()
    expect(readMobileNativeChatDraftText(draftScope!)).toBe('')
    // Draft retirement marked closedHere so snapshot reconciliation will not keep the closed preview draft.
    expect(
      moveReopenedMobileNativeChatDrafts(hostId, WORKTREE_ID, [home], [home.id])
    ).not.toContain(preview.id)
    expect(switched).toEqual([])
  })

  it('reopens an already-open local preview without sending its synthetic tab id to session.tabs.activate', async () => {
    const hostId = 'host-reopen-preview'
    const home = makeChatTab(`agent-session:${HOME_SESSION_ID}`, HOME_SESSION_ID, 'Home Chat', true)
    const calls: { method: string; params: unknown }[] = []
    const toasts: unknown[] = []
    const client = createFakeRpcClient()
    client.sendRequest = async (method, params) => {
      calls.push({ method, params })
      if (method === 'status.get') {
        return {
          id: 'status',
          ok: true,
          result: {
            capabilities: [AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY]
          }
        }
      }
      if (method === 'session.tabs.list') {
        return {
          id: 'tabs',
          ok: true,
          result: {
            tabs: [
              {
                type: 'agent-session',
                id: home.id,
                sessionId: HOME_SESSION_ID,
                agent: 'claude'
              }
            ]
          }
        }
      }
      if (method === 'orchestration.partyLocation') {
        return {
          id: 'loc',
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID }
          }
        }
      }
      if (method === 'agentSession.reveal') {
        return {
          id: 'reveal',
          ok: true,
          result: {
            ok: true,
            sessionId: LOOK_SESSION_ID,
            workspaceId: WORKTREE_ID,
            agent: 'claude',
            readable: true,
            tabless: true,
            title: 'Look around'
          }
        }
      }
      if (method === 'session.tabs.activate') {
        return {
          id: 'activate',
          ok: false,
          error: { code: 'runtime_error', message: 'tab_not_found' }
        }
      }
      throw new Error(`unexpected method: ${method}`)
    }

    let openNative!: ReturnType<typeof useMobileStructuredSessionOpening>
    let previewIdRef!: ReturnType<typeof useMobilePreviewChatTab>['previewChatTabIdRef']
    let activeIdRefOut!: { current: string | null }
    let tabsRefOut!: { current: MobileSessionTab[] }

    const Harness = (): null => {
      const [tabs, setTabs] = useState<MobileSessionTab[]>([home])
      const [activeId, setActiveId] = useState<string | null>(home.id)
      const tabsRef = useRef(tabs)
      const activeIdRef = useRef(activeId)
      const selectedIdRef = useRef<string | null>(home.id)
      const pendingSelectionRef = useRef(null)
      const tabSwitchSeqRef = useRef(0)
      useEffect(() => {
        tabsRef.current = tabs
        activeIdRef.current = activeId
      })
      const appScopeRef = useRef(
        mountFixture<Parameters<typeof useMobilePreviewChatTab>[2]['current']>({
          tabState: {
            sessionTabsRef: tabsRef,
            setSessionTabs: setTabs,
            activeSessionTabIdRef: activeIdRef,
            selectedSessionTabIdRef: selectedIdRef
          },
          selection: { pendingSelectionRef }
        })
      )
      const previewHook = useMobilePreviewChatTab(hostId, WORKTREE_ID, appScopeRef)
      const openingScope = mountFixture<Parameters<typeof useMobileStructuredSessionOpening>[0]>({
        route: { hostId, worktreeId: WORKTREE_ID },
        connection: { client, connState: 'connected' },
        tabState: {
          sessionTabsRef: tabsRef,
          activeSessionTabIdRef: activeIdRef,
          selectedSessionTabIdRef: selectedIdRef,
          tabSwitchSeqRef
        },
        selection: { pendingSelectionRef },
        feedback: {
          showToast: (msg: unknown) => {
            toasts.push(msg)
            return true
          }
        },
        tabSwitching: {
          switchSessionTab: (tab: MobileSessionTab) => {
            activeIdRef.current = tab.id
            setActiveId(tab.id)
          }
        },
        tabApplication: previewHook
      })
      openNative = useMobileStructuredSessionOpening(openingScope)
      previewIdRef = previewHook.previewChatTabIdRef
      activeIdRefOut = activeIdRef
      tabsRefOut = tabsRef
      return null
    }

    act(() => {
      renderer = create(createElement(Harness))
    })

    const source = {
      kind: 'history' as const,
      structuredSession: { sessionId: LOOK_SESSION_ID, workspaceId: WORKTREE_ID }
    }
    await act(async () => {
      await openNative(source)
    })
    expect(previewIdRef.current).toBe(`agent-session:${LOOK_SESSION_ID}`)
    expect(activeIdRefOut.current).toBe(`agent-session:${LOOK_SESSION_ID}`)
    expect(tabsRefOut.current.map((t) => t.id)).toEqual([
      home.id,
      `agent-session:${LOOK_SESSION_ID}`
    ])

    // Reopen the exact same preview again: must not send its synthetic id to session.tabs.activate.
    calls.length = 0
    await act(async () => {
      await openNative(source)
    })
    expect(calls.some((call) => call.method === 'session.tabs.activate')).toBe(false)
    expect(toasts).toEqual([])
    expect(previewIdRef.current).toBe(`agent-session:${LOOK_SESSION_ID}`)
    expect(activeIdRefOut.current).toBe(`agent-session:${LOOK_SESSION_ID}`)
    expect(
      tabsRefOut.current.filter((t) => t.id === `agent-session:${LOOK_SESSION_ID}`)
    ).toHaveLength(1)
  })

  it('surfaces the existing error message when send promotion returns tabUnconfirmed', () => {
    const delivery = mobileStructuredSendDelivery({
      status: 'refused',
      code: 'agent_session_operation_unknown',
      message: "Orca couldn't confirm what happened. Check the chat.",
      failure: {
        kind: 'refused',
        code: 'agent_session_operation_unknown',
        details: { reason: 'tabUnconfirmed' }
      }
    })
    expect(delivery).toEqual({
      outcome: 'unknown',
      error: "Orca couldn't confirm what happened. Check the chat."
    })
  })

  it('selects the existing host tab when a snapshot publishes the session before tabless reveal settles', async () => {
    const hostId = 'host-race-promoted'
    const home = makeChatTab(`agent-session:${HOME_SESSION_ID}`, HOME_SESSION_ID, 'Home Chat', true)
    const promoted = makeChatTab('agent-chat-tab-v1-promoted', LOOK_SESSION_ID, 'Look around')
    let releaseReveal!: () => void
    const revealGate = new Promise<void>((resolve) => {
      releaseReveal = resolve
    })
    let revealStarted!: () => void
    const revealEntered = new Promise<void>((resolve) => {
      revealStarted = resolve
    })
    const client = createFakeRpcClient()
    client.sendRequest = async (method) => {
      if (method === 'status.get') {
        return {
          id: 'status',
          ok: true,
          result: {
            capabilities: [AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY]
          }
        }
      }
      if (method === 'session.tabs.list') {
        return {
          id: 'tabs',
          ok: true,
          result: {
            tabs: [
              {
                type: 'agent-session',
                id: home.id,
                sessionId: HOME_SESSION_ID,
                agent: 'claude'
              }
            ]
          }
        }
      }
      if (method === 'orchestration.partyLocation') {
        return {
          id: 'loc',
          ok: true,
          result: {
            location: { kind: 'chat', sessionId: LOOK_SESSION_ID, worktreeId: WORKTREE_ID }
          }
        }
      }
      if (method === 'agentSession.reveal') {
        revealStarted()
        await revealGate
        return {
          id: 'reveal',
          ok: true,
          result: {
            ok: true,
            sessionId: LOOK_SESSION_ID,
            workspaceId: WORKTREE_ID,
            agent: 'claude',
            readable: true,
            tabless: true,
            title: 'Look around'
          }
        }
      }
      throw new Error(`unexpected method: ${method}`)
    }

    const switched: MobileSessionTab[] = []
    const opened: { id: string; sessionId: string }[] = []
    let openNative!: ReturnType<typeof useMobileStructuredSessionOpening>
    let previewIdRef!: ReturnType<typeof useMobilePreviewChatTab>['previewChatTabIdRef']
    let activeIdRefOut!: { current: string | null }
    let selectedIdRefOut!: { current: string | null }
    let tabsRefOut!: { current: MobileSessionTab[] }
    let pushHostTabs!: (next: MobileSessionTab[]) => void

    const Harness = (): null => {
      const [tabs, setTabs] = useState<MobileSessionTab[]>([home])
      const [activeId, setActiveId] = useState<string | null>(home.id)
      const tabsRef = useRef(tabs)
      const activeIdRef = useRef(activeId)
      const selectedIdRef = useRef<string | null>(home.id)
      const pendingSelectionRef = useRef(null)
      const tabSwitchSeqRef = useRef(0)
      useEffect(() => {
        tabsRef.current = tabs
        activeIdRef.current = activeId
      })
      const appScopeRef = useRef(
        mountFixture<Parameters<typeof useMobilePreviewChatTab>[2]['current']>({
          tabState: {
            sessionTabsRef: tabsRef,
            setSessionTabs: setTabs,
            activeSessionTabIdRef: activeIdRef,
            selectedSessionTabIdRef: selectedIdRef
          },
          selection: { pendingSelectionRef }
        })
      )
      const previewHook = useMobilePreviewChatTab(hostId, WORKTREE_ID, appScopeRef)
      const openingScope = mountFixture<Parameters<typeof useMobileStructuredSessionOpening>[0]>({
        route: { hostId, worktreeId: WORKTREE_ID },
        connection: { client, connState: 'connected' },
        tabState: {
          sessionTabsRef: tabsRef,
          activeSessionTabIdRef: activeIdRef,
          selectedSessionTabIdRef: selectedIdRef,
          tabSwitchSeqRef
        },
        selection: { pendingSelectionRef },
        feedback: { showToast: () => true },
        tabSwitching: {
          switchSessionTab: (tab: MobileSessionTab) => {
            switched.push(tab)
            activeIdRef.current = tab.id
            setActiveId(tab.id)
          }
        },
        tabApplication: previewHook
      })
      openNative = useMobileStructuredSessionOpening(openingScope)
      previewIdRef = previewHook.previewChatTabIdRef
      activeIdRefOut = activeIdRef
      selectedIdRefOut = selectedIdRef
      tabsRefOut = tabsRef
      pushHostTabs = (next: MobileSessionTab[]) => {
        tabsRef.current = next
        setTabs(next)
      }
      return null
    }

    act(() => {
      renderer = create(createElement(Harness))
    })

    const opening = openNative(
      {
        kind: 'history',
        structuredSession: { sessionId: LOOK_SESSION_ID, workspaceId: WORKTREE_ID }
      },
      { onOpened: (chat) => opened.push(chat) }
    )
    await revealEntered
    // Intervening host snapshot publishes the session under a real host tab id while reveal is pending.
    act(() => {
      pushHostTabs([home, promoted])
    })
    releaseReveal()
    await act(async () => {
      await opening
    })

    expect(previewIdRef.current).toBeNull()
    expect(activeIdRefOut.current).toBe(promoted.id)
    expect(selectedIdRefOut.current).toBe(promoted.id)
    expect(switched.at(-1)?.id).toBe(promoted.id)
    expect(opened).toEqual([
      expect.objectContaining({ id: promoted.id, sessionId: LOOK_SESSION_ID })
    ])
    expect(tabsRefOut.current.map((t) => t.id)).toEqual([home.id, promoted.id])
  })
})
