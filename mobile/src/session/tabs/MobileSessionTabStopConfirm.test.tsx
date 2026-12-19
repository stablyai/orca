import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionStatusEvent } from '../../../../src/shared/agent-session/agent-session-wire'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { MobileSessionTab } from './mobile-session-tabs'
import {
  mobileSessionTabStopPrompt,
  useMobileSessionKeepRunningOnClose
} from './mobile-session-tab-stop'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function makeStatusClient() {
  let subscriptions = 0
  let emitFrame: ((frame: AgentSessionStatusEvent) => void) | null = null
  const client = mountFixture<RpcClient>({
    getState: () => 'connected',
    onStateChange: () => () => {},
    getLastConnectedAt: () => 0,
    subscribe: (method, _params, onEvent) => {
      if (method === 'agentSession.subscribeStatus') {
        subscriptions += 1
        emitFrame = (frame) => onEvent(frame)
      }
      return () => {}
    }
  })
  return {
    client,
    getSubscriptions: () => subscriptions,
    emit: (frame: AgentSessionStatusEvent) => emitFrame?.(frame)
  }
}

function mountKeepRunning(client: RpcClient, tabs: readonly { tab: MobileSessionTab }[]) {
  let keepsRunning: ((tab: MobileSessionTab) => boolean) | null = null
  function Harness({ rows }: { rows: readonly { tab: MobileSessionTab }[] }) {
    keepsRunning = useMobileSessionKeepRunningOnClose(client, rows)
    return null
  }
  act(() => {
    renderer = create(createElement(Harness, { rows: tabs }))
  })
  return {
    read: () => {
      if (!keepsRunning) {
        throw new Error('hook did not render')
      }
      return keepsRunning
    }
  }
}

const terminalTab: MobileSessionTab = {
  type: 'terminal',
  id: 'term-1',
  title: 'Shell',
  terminal: 'pty-1',
  isActive: true
}

const botChatTab: MobileSessionTab = {
  type: 'agent-session',
  id: 'bot-tab',
  sessionId: 'bot-side-chat',
  title: 'Release notes',
  agent: 'claude',
  isActive: false
}

const normalChatTab: MobileSessionTab = {
  type: 'agent-session',
  id: 'normal-tab',
  sessionId: 'normal-chat',
  title: 'Feature work',
  agent: 'claude',
  isActive: false
}

describe('mobile close-confirm for bot vs non-bot agent chats', () => {
  it('does not subscribe to agentSession.subscribeStatus on terminal-only workspaces', () => {
    const { client, getSubscriptions } = makeStatusClient()
    mountKeepRunning(client, [{ tab: terminalTab }])
    expect(getSubscriptions()).toBe(0)
  })

  it('skips stop-and-close confirm for busy bot chats while still confirming non-bot chats and terminals', () => {
    const { client, getSubscriptions, emit } = makeStatusClient()
    const hook = mountKeepRunning(client, [{ tab: botChatTab }, { tab: normalChatTab }])
    expect(getSubscriptions()).toBe(1)

    emit({
      type: 'snapshot',
      sessions: [
        {
          sessionId: botChatTab.sessionId,
          workspaceId: 'folder:bot-home',
          agent: 'claude',
          status: 'working',
          hostExecutionOwned: true,
          hostExecutionPhase: 'ready',
          keepRunningOnClose: true,
          latestPrompt: '',
          updatedAt: 1_000
        },
        {
          sessionId: normalChatTab.sessionId,
          workspaceId: 'repo::/wt-1',
          agent: 'claude',
          status: 'working',
          hostExecutionOwned: true,
          hostExecutionPhase: 'ready',
          latestPrompt: '',
          updatedAt: 1_000
        }
      ]
    })

    const keepsRunning = hook.read()
    expect(
      mobileSessionTabStopPrompt(
        [{ tab: botChatTab, title: botChatTab.title, dotState: 'working' }],
        keepsRunning
      )
    ).toBeNull()

    expect(
      mobileSessionTabStopPrompt(
        [{ tab: normalChatTab, title: normalChatTab.title, dotState: 'working' }],
        keepsRunning
      )
    ).toEqual({
      tabs: [normalChatTab],
      title: 'Feature work',
      kind: 'working'
    })

    // A split containing a busy terminal pane still warns even alongside a bot chat.
    expect(
      mobileSessionTabStopPrompt(
        [
          { tab: botChatTab, title: botChatTab.title, dotState: 'working' },
          { tab: terminalTab, title: terminalTab.title, dotState: 'waiting' }
        ],
        keepsRunning
      )
    ).toEqual({
      tabs: [botChatTab, terminalTab],
      title: 'Shell',
      kind: 'waiting'
    })
  })
})
