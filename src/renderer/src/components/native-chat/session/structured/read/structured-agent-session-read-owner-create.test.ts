import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AppState } from '@/store/types'
import { MAX_RETAINED_OWN_ITEMS } from '../../../../../../../shared/agent-session/view/structured-agent-session-item-retention'
import { NATIVE_CHAT_INITIAL_LIMIT } from '../../../viewport/history/native-chat-pagination'
import { buildCompactWarmReadSnapshot } from './structured-agent-session-warm-snapshot'
import { getStructuredAgentSessionReadOwner } from './structured-agent-session-read-owner'
import { resetStructuredAgentSessionReadOwnersForTests } from './structured-agent-session-read-owner-registry'
import type { startStructuredAgentSessionReadTransport } from './structured-agent-session-read-transport'

type TransportOptions = Parameters<typeof startStructuredAgentSessionReadTransport>[0]

const transportMock = vi.hoisted((): { current: TransportOptions | null } => ({
  current: null
}))

vi.mock('./structured-agent-session-read-transport', () => ({
  startStructuredAgentSessionReadTransport: (options: TransportOptions) => {
    transportMock.current = options
    return {
      flush: () => {},
      dispose: () => {
        if (transportMock.current === options) {
          transportMock.current = null
        }
      },
      captureHistoryReadGuard: () => () => false
    }
  }
}))

const TARGET: RuntimeClientTarget = { kind: 'local' }
const EFFECTS = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transport start only reads settings from AppState.
  getState: () => ({ settings: {} }) as AppState,
  subscribeRetryNow: () => () => {},
  showsReplyText: true
}

const DEEP_COUNT = MAX_RETAINED_OWN_ITEMS + 150

function makeItems(count: number): AgentJournalRenderItem[] {
  return Array.from({ length: count }, (_, index) => {
    const sequence = index + 1
    return {
      itemId: `item-${sequence}`,
      revision: 1,
      sequence,
      observedAt: sequence * 1000,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: `row ${sequence}` }]
      }
    }
  })
}

function loadDeepOwner(sessionId: string, working?: boolean) {
  const owner = getStructuredAgentSessionReadOwner(sessionId, TARGET)
  const deactivate = owner.activate(EFFECTS)
  const oldest = { epoch: 'epoch-1', sequence: 1 }
  const newest = { epoch: 'epoch-1', sequence: DEEP_COUNT }
  const snapshot: Extract<AgentSessionSubscribeEvent, { type: 'snapshot' }> = {
    type: 'snapshot',
    sessionId,
    fence: 1,
    page: {
      sessionId,
      epoch: 'epoch-1',
      fence: 1,
      direction: 'tail',
      items: makeItems(DEEP_COUNT),
      working,
      removedItemIds: [],
      submissions: [],
      window: { oldest, newest, nextCursor: newest },
      liveCursor: newest,
      hasOlder: false,
      hasNewer: false
    }
  }
  transportMock.current?.applyEvent(snapshot, { opensSubscription: true })
  expect(owner.getSnapshot().state.items.length).toBe(DEEP_COUNT)
  return { owner, deactivate }
}

describe('structured read owner parked history retention', () => {
  afterEach(() => {
    transportMock.current = null
    resetStructuredAgentSessionReadOwnersForTests()
  })

  it('keeps loaded rows across release and kept-owner reuse when parked, and unparks on retainHistory or trimHistory', () => {
    const { owner, deactivate } = loadDeepOwner('parked-session')
    const release = owner.retainHistory()

    // Parking the hold keeps loaded rows when the view releases and the owner enters the kept set.
    release(true)
    deactivate()

    const reopened = getStructuredAgentSessionReadOwner('parked-session', TARGET)
    expect(reopened).toBe(owner)
    expect(reopened.getSnapshot().state.items.length).toBe(DEEP_COUNT)

    // retainHistory clears parked so a subsequent unparked release trims back to the initial window.
    const nextRelease = reopened.retainHistory()
    nextRelease()
    expect(reopened.getSnapshot().state.items.length).toBe(NATIVE_CHAT_INITIAL_LIMIT)
  })

  it('unparks and trims on trimHistory, while an unparked release trims immediately', () => {
    const first = loadDeepOwner('trim-unparks')
    const parkedRelease = first.owner.retainHistory()
    parkedRelease(true)
    first.deactivate()
    expect(first.owner.getSnapshot().state.items.length).toBe(DEEP_COUNT)

    first.owner.trimHistory()
    expect(first.owner.getSnapshot().state.items.length).toBe(MAX_RETAINED_OWN_ITEMS)

    const second = loadDeepOwner('unparked-release')
    const unparkedRelease = second.owner.retainHistory()
    unparkedRelease(false)
    second.deactivate()
    expect(second.owner.getSnapshot().state.items.length).toBe(NATIVE_CHAT_INITIAL_LIMIT)
  })

  it.each([
    { working: false, rows: 75 },
    { working: undefined, rows: 300 }
  ])('keeps the $rows-row initial window until the bookmark clears', ({ working, rows }) => {
    const { owner, deactivate } = loadDeepOwner('bookmark', working)
    owner.retainHistory()(true)
    deactivate()

    const retry = owner.activate({ ...EFFECTS, hasReadingPosition: () => true })
    owner.retainHistory()()
    owner.trimHistory()
    retry()
    expect(owner.createWarmSnapshot?.()?.snapshot.state.items).toHaveLength(rows)

    const restored = owner.activate({ ...EFFECTS, hasReadingPosition: () => false })
    restored()
    expect(owner.createWarmSnapshot?.()?.snapshot.state.items).toHaveLength(40)
  })

  it('falls back to cold hydration when a provider frame shortens a paged legacy bookmark', () => {
    const { owner, deactivate } = loadDeepOwner('legacy-bookmark')
    const snapshot = owner.getSnapshot()
    const items = makeItems(300)
    items[0]!.body = {
      kind: 'status',
      text: '',
      providerFrame: {
        provider: 'codex',
        kind: 'notification',
        payload: { head: '', byteLength: 0, digest: '', truncated: false }
      }
    }
    const state = { ...snapshot.state, items, hasOlder: true }
    expect(
      buildCompactWarmReadSnapshot({ ...snapshot, state, preserveInitialPage: true })
    ).toBeNull()
    deactivate()
  })

  it('ignores duplicate release calls so a stale release cannot re-park or corrupt reader count', () => {
    const { owner, deactivate } = loadDeepOwner('idempotent-release')
    const firstRelease = owner.retainHistory()
    firstRelease(true)
    deactivate()

    // Unpark via a new hold; calling the stale release again must be a no-op.
    const secondRelease = owner.retainHistory()
    firstRelease(true)
    secondRelease()
    expect(owner.getSnapshot().state.items.length).toBe(NATIVE_CHAT_INITIAL_LIMIT)
  })
})
