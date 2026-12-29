import { describe, expect, it, vi } from 'vitest'
import type {
  AgentSessionConversationName,
  AgentSessionStatusEvent
} from '#shared/agent-session/agent-session-wire'
import {
  applyAgentSessionConversationNames,
  foldAgentSessionConversationNames,
  type AgentSessionConversationNames
} from '#shared/agent-session/conversation-naming/agent-session-conversation-names'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { AgentSessionAssociationObservation } from '#shared/agent-session/view/agent-session-status-snapshot-fold'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '#shared/remote-runtime/remote-runtime-memory-limits'
import { StructuredAgentSessionStatusFeed } from './structured-agent-session-status-feed'
import {
  STRUCTURED_STATUS_SNAPSHOT_MAX_BYTES,
  structuredAgentSessionNamingSnapshot,
  structuredAgentSessionNamingSnapshots,
  type StructuredAgentSessionStatusFeedDeps
} from './structured-agent-session-status-feed-deps'

function makeConversation(
  sessionId: string,
  conversationName: string | null,
  overrides: Partial<AgentSessionConversationView> = {}
): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming snapshots read only sessionId, provider, conversationName, conversationNameSource, and forkedFrom.
  return {
    sessionId,
    provider: 'claude',
    conversationName,
    forkedFrom: null,
    ...overrides
  } as unknown as AgentSessionConversationView
}

function makeDeps(
  records: AgentSessionConversationView[],
  namingActive: string[] = []
): { deps: StructuredAgentSessionStatusFeedDeps; warn: ReturnType<typeof vi.fn> } {
  const byId = new Map(records.map((entry) => [entry.sessionId, entry]))
  const warn = vi.fn()
  const deps: StructuredAgentSessionStatusFeedDeps = {
    sessions: new Map(),
    getConversation: (sessionId) => byId.get(sessionId) ?? null,
    listConversations: () => records,
    namingActiveSessionIds: () => namingActive,
    now: () => 1_000,
    logger: { warn, error: vi.fn() }
  }
  return { deps, warn }
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

describe('structuredAgentSessionNamingSnapshots', () => {
  it('returns one snapshot omitting conversationNames when empty', () => {
    const { deps, warn } = makeDeps([], ['active-1'])
    const frames = structuredAgentSessionNamingSnapshots(deps)

    expect(frames).toEqual([
      { type: 'snapshot', sessions: [], namingActiveSessionIds: ['active-1'] }
    ])
    expect(warn).not.toHaveBeenCalled()
  })

  it('returns a single frame identical to structuredAgentSessionNamingSnapshot for small payloads', () => {
    const records = [
      makeConversation('sess-1', 'Alpha', { conversationNameSource: 'user' }),
      makeConversation('sess-2', '日本語タイトル \\ "quoted" 🚀')
    ]
    const { deps } = makeDeps(records, ['sess-1'])

    const frames = structuredAgentSessionNamingSnapshots(deps)
    expect(frames).toHaveLength(1)
    expect(frames[0]).toEqual(structuredAgentSessionNamingSnapshot(deps))
  })

  it('splits a >4 MiB UTF-8 payload across frames within the outbound budget and restores every entry on both desktop and mobile reducers', () => {
    // Each entry includes multi-byte Japanese/emoji characters and JSON escapes (\" and \\) to prove exact UTF-8 JSON sizing.
    const titleSuffix = '日本語チャットタイトル_"quote"\\slash_🚀'.repeat(4)
    const count = 16_000
    const records = Array.from({ length: count }, (_, index) =>
      makeConversation(`session-${index.toString().padStart(5, '0')}`, `${index}:${titleSuffix}`, {
        provider: index % 2 === 0 ? 'claude' : 'codex',
        ...(index % 5 === 0 ? { conversationNameSource: 'user' as const } : {})
      })
    )
    const activeIds = ['session-00001', 'session-00042']
    const { deps, warn } = makeDeps(records, activeIds)

    const wholeBytes = jsonBytes(structuredAgentSessionNamingSnapshot(deps))
    expect(wholeBytes).toBeGreaterThan(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)

    const frames = structuredAgentSessionNamingSnapshots(deps)
    expect(frames.length).toBeGreaterThan(1)
    expect(warn).not.toHaveBeenCalled()

    const appliedDesktop = new Map<string, AgentSessionConversationName>()
    let foldedMobile: AgentSessionConversationNames = new Map()
    const associations = new AgentSessionAssociationObservation()

    for (const frame of frames) {
      expect(frame.type).toBe('snapshot')
      if (frame.type !== 'snapshot') {
        continue
      }
      expect(frame.sessions).toEqual([])
      expect(frame.namingActiveSessionIds).toEqual(activeIds)
      expect(jsonBytes(frame)).toBeLessThanOrEqual(STRUCTURED_STATUS_SNAPSHOT_MAX_BYTES)
      expect(jsonBytes(frame)).toBeLessThan(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)

      // Naming chunks must not prematurely confirm associations before the status snapshot arrives.
      expect(associations.observe(frame)).toBe(false)
      applyAgentSessionConversationNames(appliedDesktop, frame)
      foldedMobile = foldAgentSessionConversationNames(foldedMobile, frame)
    }

    expect(associations.revision).toBe(0)
    expect(associations.observe({ type: 'snapshot', sessions: [] })).toBe(true)
    expect(associations.revision).toBe(1)

    expect(appliedDesktop.size).toBe(count)
    expect(foldedMobile.size).toBe(count)
    for (const record of records) {
      const desktopEntry = appliedDesktop.get(record.sessionId)
      const mobileEntry = foldedMobile.get(record.sessionId)
      expect(desktopEntry?.conversationName).toBe(record.conversationName)
      expect(desktopEntry?.agent).toBe(record.provider)
      expect(mobileEntry).toEqual(desktopEntry)
    }
  })

  it('skips an entry larger than maxBytes without looping or crashing and preserves surrounding entries', () => {
    const small1 = makeConversation('s-1', 'ok-1')
    const huge = makeConversation('s-huge', 'あ'.repeat(100))
    const small2 = makeConversation('s-2', 'ok-2')
    const { deps, warn } = makeDeps([small1, huge, small2], ['s-1'])

    const singleMaxBytes = 250
    const frames = structuredAgentSessionNamingSnapshots(deps, singleMaxBytes)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(frames.length).toBeGreaterThanOrEqual(1)
    const restored = new Map<string, AgentSessionConversationName>()
    for (const frame of frames) {
      expect(jsonBytes(frame)).toBeLessThanOrEqual(singleMaxBytes)
      applyAgentSessionConversationNames(restored, frame)
    }
    expect([...restored.keys()].sort()).toEqual(['s-1', 's-2'])
  })

  it('emits a base snapshot frame with namingActiveSessionIds when every entry exceeds maxBytes', () => {
    const huge = makeConversation('s-huge', 'x'.repeat(200))
    const { deps, warn } = makeDeps([huge], ['active-only'])

    const frames = structuredAgentSessionNamingSnapshots(deps, 150)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(frames).toEqual([
      { type: 'snapshot', sessions: [], namingActiveSessionIds: ['active-only'] }
    ])
  })

  it('drops the snapshot with a warning when the base frame itself exceeds maxBytes', () => {
    const { deps, warn } = makeDeps([makeConversation('s-1', 'ok')], ['active-1', 'active-2'])

    const frames = structuredAgentSessionNamingSnapshots(deps, 20)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(frames).toEqual([])
  })

  it('delivers all chunked naming snapshots before the trailing status snapshot on subscribe', () => {
    const titleSuffix = '日本語チャットタイトル_'.repeat(12)
    const count = 16_000
    const records = Array.from({ length: count }, (_, index) =>
      makeConversation(`chat-${index}`, `${index}:${titleSuffix}`)
    )
    const { deps } = makeDeps(records, ['chat-3'])
    const feed = new StructuredAgentSessionStatusFeed(deps)
    const emitted: AgentSessionStatusEvent[] = []

    const unsubscribe = feed.subscribe({
      id: 'sub-1',
      emit: (event) => emitted.push(event)
    })

    expect(emitted.length).toBeGreaterThan(2)
    const namingFrames = emitted.slice(0, -1)
    const restored = new Map<string, AgentSessionConversationName>()
    for (const frame of namingFrames) {
      expect(frame).toMatchObject({
        type: 'snapshot',
        sessions: [],
        namingActiveSessionIds: ['chat-3']
      })
      expect(jsonBytes(frame)).toBeLessThanOrEqual(STRUCTURED_STATUS_SNAPSHOT_MAX_BYTES)
      applyAgentSessionConversationNames(restored, frame)
    }
    expect(restored.size).toBe(count)
    expect(emitted.at(-1)).toEqual({ type: 'snapshot', sessions: [] })

    unsubscribe()
    expect(emitted.at(-1)).toEqual({ type: 'end' })
  })
})
