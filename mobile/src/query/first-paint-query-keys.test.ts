import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import { encodeNativeChatTranscriptIdentity } from '../../../src/shared/native-chat/transcript/messages/native-chat-transcript-retention'
import {
  structuredChatTranscriptIdentity,
  terminalChatTranscriptIdentity
} from '../session/native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { sessionTabsKey } from '../session/tabs/mobile-session-last-tabs'
import type { MobileSessionTab } from '../session/tabs/mobile-session-tabs'
import { firstPaintChatTranscriptIdentity, firstPaintQueryKeys } from './first-paint-query-keys'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const HOST_ID = 'host-1'
const WORKTREE_ID = 'wt-1'

const AGENT_TAB_A: MobileSessionTab = {
  type: 'agent-session',
  id: 'tab-a',
  sessionId: 'session-a',
  agent: 'claude',
  title: 'Chat A',
  isActive: true
}

const AGENT_TAB_B: MobileSessionTab = {
  type: 'agent-session',
  id: 'tab-b',
  sessionId: 'session-b',
  agent: 'claude',
  title: 'Chat B',
  isActive: false
}

const TERMINAL_LEAF_B = '00000000-0000-4000-8000-000000000002'
const TERMINAL_LEAF_SHELL = '00000000-0000-4000-8000-000000000003'

const TERMINAL_CHAT_TAB: MobileSessionTab = {
  type: 'terminal',
  id: 'term-tab',
  parentTabId: 'term-tab',
  leafId: TERMINAL_LEAF_B,
  terminal: 'pty-b',
  title: 'Claude term',
  isActive: false,
  launchAgent: 'claude',
  nativeChatIdentity: {
    terminal: 'pty-b',
    agent: 'claude',
    sessionId: 'term-session-b',
    transcriptPath: '/tmp/claude-b.jsonl'
  }
}

const PLAIN_SHELL_TAB: MobileSessionTab = {
  type: 'terminal',
  id: 'shell-tab',
  parentTabId: 'shell-tab',
  leafId: TERMINAL_LEAF_SHELL,
  terminal: 'pty-shell',
  title: 'zsh',
  isActive: false
}

const GROUP_MEMBER_TAB: MobileSessionTab = {
  type: 'agent-session',
  id: 'group-tab',
  sessionId: 'bot-group-member-1',
  agent: 'claude',
  title: 'Group member',
  isActive: false
}

function seedLocalTabs(tabs: MobileSessionTab[], hostId = HOST_ID, worktreeId = WORKTREE_ID) {
  const queryClient = new QueryClient()
  queryClient.setQueryData(sessionTabsKey(hostId, 'local', worktreeId), tabs)
  return queryClient
}

function sessionUrl(params: Record<string, string>, hostId = HOST_ID, worktreeId = WORKTREE_ID) {
  const query = new URLSearchParams(params).toString()
  return new URL(`https://orca.local/h/${hostId}/session/${worktreeId}${query ? `?${query}` : ''}`)
}

describe('firstPaintChatTranscriptIdentity notification pane targeting', () => {
  it('returns the targeted inactive agent-session transcript identity instead of the active tab', () => {
    const queryClient = seedLocalTabs([AGENT_TAB_A, AGENT_TAB_B])
    const expected = structuredChatTranscriptIdentity(
      encodeNativeChatTranscriptIdentity([HOST_ID, WORKTREE_ID]),
      'session-b'
    )
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ paneKey: chatPaneKey('session-b') })
      )
    ).toBe(expected)
  })

  it('returns the targeted terminal chat transcript identity when matched by paneKey', () => {
    const queryClient = seedLocalTabs([AGENT_TAB_A, TERMINAL_CHAT_TAB])
    const expected = terminalChatTranscriptIdentity(
      encodeNativeChatTranscriptIdentity([HOST_ID, WORKTREE_ID]),
      'claude',
      'term-session-b',
      '/tmp/claude-b.jsonl'
    )
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ paneKey: `term-tab:${TERMINAL_LEAF_B}` })
      )
    ).toBe(expected)
  })

  it('preserves active-tab restore when no paneKey is present', () => {
    const queryClient = seedLocalTabs([AGENT_TAB_A, AGENT_TAB_B])
    const expected = structuredChatTranscriptIdentity(
      encodeNativeChatTranscriptIdentity([HOST_ID, WORKTREE_ID]),
      'session-a'
    )
    expect(firstPaintChatTranscriptIdentity(queryClient, HOST_ID, sessionUrl({}))).toBe(expected)
  })

  it('returns null for unknown, bot-items, group-member, and plain-shell paneKeys instead of falling back to active tab', () => {
    const queryClient = seedLocalTabs([AGENT_TAB_A, PLAIN_SHELL_TAB, GROUP_MEMBER_TAB])
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ paneKey: chatPaneKey('session-missing') })
      )
    ).toBeNull()
    expect(
      firstPaintChatTranscriptIdentity(queryClient, HOST_ID, sessionUrl({ paneKey: 'bot-items' }))
    ).toBeNull()
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ paneKey: chatPaneKey('bot-group-member-1') })
      )
    ).toBeNull()
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ paneKey: `shell-tab:${TERMINAL_LEAF_SHELL}` })
      )
    ).toBeNull()
  })

  it('isolates cached tab lookup by hostId, worktreeId, and executionHost', () => {
    const queryClient = seedLocalTabs([AGENT_TAB_A, AGENT_TAB_B])
    const remoteExec = 'runtime:srv-1'
    const remoteTab: MobileSessionTab = {
      type: 'agent-session',
      id: 'remote-tab',
      sessionId: 'remote-session',
      agent: 'claude',
      title: 'Remote',
      isActive: false
    }
    queryClient.setQueryData(sessionTabsKey(HOST_ID, remoteExec, WORKTREE_ID), [remoteTab])

    // Mismatched host or worktree must never read local cache.
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        'host-2',
        sessionUrl({ paneKey: chatPaneKey('session-b') }, 'host-2', WORKTREE_ID)
      )
    ).toBeNull()
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ paneKey: chatPaneKey('session-b') }, HOST_ID, 'wt-2')
      )
    ).toBeNull()

    // Explicit executionHost reads only its own scope.
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ executionHost: remoteExec, paneKey: chatPaneKey('session-b') })
      )
    ).toBeNull()
    expect(
      firstPaintChatTranscriptIdentity(
        queryClient,
        HOST_ID,
        sessionUrl({ executionHost: remoteExec, paneKey: chatPaneKey('remote-session') })
      )
    ).toBe(
      structuredChatTranscriptIdentity(
        encodeNativeChatTranscriptIdentity([HOST_ID, WORKTREE_ID]),
        'remote-session'
      )
    )

    // Malformed explicit executionHost must fail closed instead of falling back to local.
    const badRoute = sessionUrl({
      executionHost: 'bad-host',
      paneKey: chatPaneKey('session-b')
    })
    expect(firstPaintChatTranscriptIdentity(queryClient, HOST_ID, badRoute)).toBeNull()
    expect(firstPaintQueryKeys(HOST_ID, badRoute)).toEqual([])
  })
})
