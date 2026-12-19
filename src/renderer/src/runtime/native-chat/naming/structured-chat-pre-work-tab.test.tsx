// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import { clearDraftMemoryForTests } from '@/components/native-chat/drafts/native-chat-composer-draft-memory'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '@/components/native-chat/drafts/native-chat-composer-draft-load'
import { resetNativeChatComposerDraftPersistenceForTests } from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  readNativeChatComposerDraft,
  setNativeChatComposerTargetSelection
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import {
  resolvePreWorkChatTabPresentation,
  useStructuredChatTabPreWorkStagedAgent
} from './structured-conversation-name'

const mocks = vi.hoisted(() => {
  const summaries = new Map<string, AgentSessionStatusSummary>()
  const listeners = new Map<string, Set<() => void>>()
  const feed = {
    activate: () => () => {},
    getSnapshot: () => summaries,
    getNamingSnapshot: () => new Map(),
    subscribeSession: (sessionId: string, listener: () => void) => {
      let set = listeners.get(sessionId)
      if (!set) {
        set = new Set()
        listeners.set(sessionId, set)
      }
      set.add(listener)
      return () => set?.delete(listener)
    }
  }
  const emit = (sessionId: string, summary: AgentSessionStatusSummary | undefined) => {
    if (summary) {
      summaries.set(sessionId, summary)
    } else {
      summaries.delete(sessionId)
    }
    listeners.get(sessionId)?.forEach((listener) => listener())
  }
  return { summaries, listeners, feed, emit }
})

vi.mock('../session-ownership/structured-agent-session-owner', () => ({
  structuredAgentSessionOwnerForTab: () => 'local',
  structuredAgentSessionTargetForHost: (host: string | null) =>
    host === 'local' ? { kind: 'local' } : null
}))

vi.mock('../status/structured-agent-session-status-feed', () => ({
  getStructuredAgentSessionStatusFeed: () => mocks.feed
}))

beforeEach(async () => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  mocks.summaries.clear()
  mocks.listeners.clear()
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  resetNativeChatComposerDraftLoadForTests()
})

const TAB = { entityId: 'session-1', worktreeId: 'wt-1', executionHostId: 'local' as const }

describe('useStructuredChatTabPreWorkStagedAgent', () => {
  it('follows host stagedTargetSelection and optimistic draft pick only while pre-work empty', () => {
    const scope = structuredAgentSessionDraftScopeKey(TAB.entityId)
    const { result } = renderHook(() => useStructuredChatTabPreWorkStagedAgent(TAB))
    expect(result.current).toBeNull()

    // Confirmed empty chat (status: null) with optimistic composer draft pick before host echoes.
    act(() => {
      setNativeChatComposerTargetSelection(scope, { agent: 'codex', pickedFromAgent: 'claude' })
      mocks.emit(TAB.entityId, {
        sessionId: TAB.entityId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: null,
        latestPrompt: '',
        updatedAt: 1
      })
    })
    expect(result.current).toBe('codex')

    // Host publishes stagedTargetSelection; survives even if local draft is cleared (other window).
    act(() => {
      setNativeChatComposerTargetSelection(scope, undefined)
      mocks.emit(TAB.entityId, {
        sessionId: TAB.entityId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: null,
        stagedTargetSelection: { agent: 'codex' },
        latestPrompt: '',
        updatedAt: 2
      })
    })
    expect(result.current).toBe('codex')

    // Once a turn exists (status !== null), pre-work override turns off even if a switch is staged.
    act(() => {
      mocks.emit(TAB.entityId, {
        sessionId: TAB.entityId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: 'idle',
        stagedTargetSelection: { agent: 'codex' },
        latestPrompt: 'First turn',
        updatedAt: 3
      })
    })
    expect(result.current).toBeNull()
  })

  it('clears a stale local draft on host clear so unmount/remount cannot resurrect it while new optimistic picks still work', () => {
    const scope = structuredAgentSessionDraftScopeKey(TAB.entityId)
    const first = renderHook(() => useStructuredChatTabPreWorkStagedAgent(TAB))

    // Local pick is echoed by host while composer is mounted.
    act(() => {
      setNativeChatComposerTargetSelection(scope, { agent: 'codex', pickedFromAgent: 'claude' })
      mocks.emit(TAB.entityId, {
        sessionId: TAB.entityId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: null,
        stagedTargetSelection: { agent: 'codex' },
        latestPrompt: '',
        updatedAt: 1
      })
    })
    expect(first.result.current).toBe('codex')

    // Another window clears stagedTargetSelection on the host while this window's composer is unmounted.
    act(() => {
      mocks.emit(TAB.entityId, {
        sessionId: TAB.entityId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: null,
        latestPrompt: '',
        updatedAt: 2
      })
    })
    expect(first.result.current).toBeNull()

    // Windowed tab strip unmounts the offscreen tab row and remounts it on scroll-back: stale draft must not return.
    first.unmount()
    const remounted = renderHook(() => useStructuredChatTabPreWorkStagedAgent(TAB))
    expect(remounted.result.current).toBeNull()

    // A new optimistic local pick afterward still updates immediately before the host echoes it.
    act(() => {
      setNativeChatComposerTargetSelection(scope, { agent: 'gemini', pickedFromAgent: 'claude' })
    })
    expect(remounted.result.current).toBe('gemini')
  })

  it('preserves a newer optimistic local draft when a stale host clear arrives for an earlier agent', () => {
    const scope = structuredAgentSessionDraftScopeKey(TAB.entityId)
    const { result } = renderHook(() => useStructuredChatTabPreWorkStagedAgent(TAB))

    // Initial pick of codex is echoed by the host.
    act(() => {
      setNativeChatComposerTargetSelection(scope, { agent: 'codex', pickedFromAgent: 'claude' })
      mocks.emit(TAB.entityId, {
        sessionId: TAB.entityId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: null,
        stagedTargetSelection: { agent: 'codex' },
        latestPrompt: '',
        updatedAt: 1
      })
    })
    expect(result.current).toBe('codex')

    // This window stores a newer optimistic pick (antigravity) before another window's clear of codex arrives.
    act(() => {
      setNativeChatComposerTargetSelection(scope, {
        agent: 'antigravity',
        modelLabel: 'Gemini 4',
        pickedFromAgent: 'claude'
      })
      mocks.emit(TAB.entityId, {
        sessionId: TAB.entityId,
        workspaceId: 'wt-1',
        agent: 'claude',
        status: null,
        latestPrompt: '',
        updatedAt: 2
      })
    })
    expect(result.current).toBe('antigravity')
    expect(readNativeChatComposerDraft(scope).targetSelection).toEqual({
      agent: 'antigravity',
      modelLabel: 'Gemini 4',
      pickedFromAgent: 'claude'
    })
  })
})

describe('resolvePreWorkChatTabPresentation', () => {
  it('updates icon agent and default tab label for an unnamed pre-work empty chat', () => {
    expect(
      resolvePreWorkChatTabPresentation({
        baseAgent: 'claude',
        preWorkStagedAgent: 'codex',
        tabLabel: 'Claude Chat',
        conversationName: null,
        customLabel: null,
        userNamed: false,
        isBotChat: false
      })
    ).toEqual({ agent: 'codex', label: 'Codex Chat' })
  })

  it('keeps user-renamed, host-named, and non-default labels untouched', () => {
    expect(
      resolvePreWorkChatTabPresentation({
        baseAgent: 'claude',
        preWorkStagedAgent: 'codex',
        tabLabel: 'Claude Chat',
        conversationName: null,
        customLabel: 'My Custom Tab',
        userNamed: false,
        isBotChat: false
      })
    ).toEqual({ agent: 'codex', label: 'Claude Chat' })

    expect(
      resolvePreWorkChatTabPresentation({
        baseAgent: 'claude',
        preWorkStagedAgent: 'codex',
        tabLabel: 'Claude Chat',
        conversationName: 'Claude Chat',
        customLabel: null,
        userNamed: true,
        isBotChat: false
      })
    ).toEqual({ agent: 'codex', label: 'Claude Chat' })

    expect(
      resolvePreWorkChatTabPresentation({
        baseAgent: 'claude',
        preWorkStagedAgent: 'codex',
        tabLabel: 'Forked Spec',
        conversationName: null,
        customLabel: null,
        userNamed: false,
        isBotChat: false
      })
    ).toEqual({ agent: 'codex', label: 'Forked Spec' })
  })

  it('leaves started chats and bot chats untouched', () => {
    expect(
      resolvePreWorkChatTabPresentation({
        baseAgent: 'claude',
        preWorkStagedAgent: null,
        tabLabel: 'Claude Chat',
        conversationName: null,
        customLabel: null,
        userNamed: false,
        isBotChat: false
      })
    ).toEqual({ agent: 'claude', label: 'Claude Chat' })

    expect(
      resolvePreWorkChatTabPresentation({
        baseAgent: 'claude',
        preWorkStagedAgent: 'codex',
        tabLabel: 'Claude Chat',
        conversationName: null,
        customLabel: null,
        userNamed: false,
        isBotChat: true
      })
    ).toEqual({ agent: 'claude', label: 'Claude Chat' })
  })
})
