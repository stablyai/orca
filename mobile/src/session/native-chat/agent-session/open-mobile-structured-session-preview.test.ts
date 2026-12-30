import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_REVEAL_BACKGROUND_PREVIEW_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { MobileSessionTab } from '../../tabs/mobile-session-tabs'
import {
  reconcilePreviewChatTab,
  withoutPreviewChatTab,
  type PreviewChatTab
} from '../../tabs/preview-chat-tab'
import { openMobileStructuredSession } from './open-mobile-structured-session'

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
})
