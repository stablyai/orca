import { describe, expect, it } from 'vitest'
import { EMPTY_STRUCTURED_AGENT_SESSION } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  reduceStructuredChatState,
  storedStructuredAgentSessionState
} from './mobile-native-chat-transcript-writer'
import type {
  StructuredAgentSessionAction,
  StructuredAgentSessionState
} from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { AgentSessionSubscribeEvent } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../../src/shared/agent-session/requests/agent-session-current-requests-capability'
import { actionableStructuredPrompts } from '../../input/prompts/mobile-structured-actionable-prompt'

const S = 'session-a'
const marker = {
  contract: AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY,
  sessionId: S,
  epoch: 'epoch-a',
  publisher: 'publisher-a',
  revision: 1,
  owner: 'owner-a',
  version: 'v1'
}
const card: AgentJournalRenderItem = {
  itemId: 'a1',
  revision: 1,
  sequence: 2,
  observedAt: 2,
  body: {
    kind: 'approval',
    title: 'Run a command?',
    detail: null,
    options: [{ id: 'allow', label: 'Allow' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

/** A transcript read back from the phone's storage: the journal only, unconfirmed by any host. */
function restored(): StructuredAgentSessionState {
  return storedStructuredAgentSessionState({
    kind: 'structured',
    savedAt: 1,
    journal: {
      epoch: 'epoch-a',
      cursor: { epoch: 'epoch-a', sequence: 2 },
      fence: 1,
      items: [card],
      submissions: [],
      hasOlder: false
    }
  })
}

function openingBatch(actionablePromptIds?: string[]): StructuredAgentSessionAction {
  const event: AgentSessionSubscribeEvent = {
    type: 'batch',
    sessionId: S,
    batch: {
      cursor: { epoch: 'epoch-a', sequence: 2 },
      items: [],
      removedItemIds: [],
      submissions: []
    },
    fence: 1,
    currentRequests: marker,
    ...(actionablePromptIds ? { actionablePromptIds } : {})
  }
  return { type: 'event', event, opensSubscription: true }
}

/** A markerless opening snapshot: the host's own page of the journal, listing the card as actionable. */
function hostSnapshot(): StructuredAgentSessionAction {
  return {
    type: 'event',
    opensSubscription: true,
    event: {
      type: 'snapshot',
      sessionId: S,
      fence: 1,
      page: {
        sessionId: S,
        epoch: 'epoch-a',
        fence: 1,
        direction: 'tail',
        items: [card],
        removedItemIds: [],
        submissions: [],
        window: {
          oldest: { epoch: 'epoch-a', sequence: 2 },
          newest: { epoch: 'epoch-a', sequence: 2 },
          nextCursor: { epoch: 'epoch-a', sequence: 2 }
        },
        liveCursor: { epoch: 'epoch-a', sequence: 2 },
        actionablePromptIds: ['a1'],
        hasOlder: false,
        hasNewer: false
      }
    }
  }
}

function markerlessOpening(actionablePromptIds: string[]): StructuredAgentSessionAction {
  return {
    type: 'event',
    opensSubscription: true,
    event: {
      type: 'batch',
      sessionId: S,
      batch: {
        cursor: { epoch: 'epoch-a', sequence: 2 },
        items: [],
        removedItemIds: [],
        submissions: []
      },
      fence: 1,
      actionablePromptIds
    }
  }
}

function liveMarker(sequence: number, version = 'v1', revision = 1): StructuredAgentSessionAction {
  return {
    type: 'event',
    event: {
      type: 'batch',
      sessionId: S,
      batch: {
        cursor: { epoch: 'epoch-a', sequence },
        items: [],
        removedItemIds: [],
        submissions: []
      },
      fence: 1,
      currentRequests: { ...marker, version, revision }
    }
  }
}

const reduce = (state: StructuredAgentSessionState, ...actions: StructuredAgentSessionAction[]) =>
  actions.reduce((current, action) => reduceStructuredChatState(current, action, 0), state)
const cards = (state: StructuredAgentSessionState) =>
  actionableStructuredPrompts(state).map((item) => item.itemId)

describe('a transcript restored from disk, opened on the phone', () => {
  it('loading changes nothing about its requests', () => {
    const loading = reduce(restored(), { type: 'loading' })
    expect(loading.requestMarker).toBeUndefined()
    expect(loading.currentRequests).toBeUndefined()
  })

  it.each([
    ['with the actionable list', ['a1']],
    ['without the actionable list', undefined]
  ])('its first marked batch, %s, keeps no disk row before the host answers', (_name, ids) => {
    const opened = reduce(restored(), { type: 'loading' }, openingBatch(ids))
    expect(opened.requestMarker?.version).toBe('v1')
    expect(opened.currentRequests).toEqual([])
    expect(cards(opened)).toEqual([])
  })

  it('a first marked snapshot keeps no disk row before the host answers', () => {
    const snapshot: StructuredAgentSessionAction = {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'snapshot',
        sessionId: S,
        fence: 1,
        currentRequests: marker,
        page: {
          sessionId: S,
          epoch: 'epoch-a',
          fence: 1,
          direction: 'tail',
          items: [card],
          removedItemIds: [],
          submissions: [],
          window: {
            oldest: { epoch: 'epoch-a', sequence: 2 },
            newest: { epoch: 'epoch-a', sequence: 2 },
            nextCursor: { epoch: 'epoch-a', sequence: 2 }
          },
          liveCursor: { epoch: 'epoch-a', sequence: 2 },
          actionablePromptIds: ['a1'],
          hasOlder: false,
          hasNewer: false
        }
      }
    }
    const opened = reduce(restored(), snapshot)
    expect(opened.currentRequests).toEqual([])
    expect(cards(opened)).toEqual([])
  })

  it('a hung first answer shows no disk row; the answer brings the card back', () => {
    const opened = reduce(restored(), openingBatch(['a1']))
    expect(cards(opened)).toEqual([])
    const answered = reduce(opened, { type: 'requests-complete', marker, items: [card] })
    expect(cards(answered)).toEqual(['a1'])
  })

  it('rows a host page brought (no disk copy) are kept through a later marker', () => {
    const fromHost = reduce(EMPTY_STRUCTURED_AGENT_SESSION, hostSnapshot())
    expect(cards(fromHost)).toEqual(['a1'])
    const marked = reduce(fromHost, liveMarker(3))
    expect(marked.currentRequests).toBeUndefined()
    expect(cards(marked)).toEqual(['a1'])
  })

  it('after the answer, a markerless reopen and a later marker still keep no disk row', () => {
    const answered = reduce(restored(), openingBatch(['a1']), {
      type: 'requests-complete',
      marker,
      items: [card]
    })
    expect(cards(answered)).toEqual(['a1'])
    // Reconnect: the reader starts over, opening without a marker, and the disk rows stay put.
    const reopened = reduce(answered, { type: 'loading' }, markerlessOpening(['a1']))
    expect(reopened.requestMarker).toBeUndefined()
    const marked = reduce(reopened, liveMarker(3, 'v2', 2))
    expect(marked.currentRequests).toEqual([])
    expect(cards(marked)).toEqual([])
  })

  it('a host page replacing the disk rows ends the mark; a later marker then keeps the card', () => {
    const replaced = reduce(restored(), hostSnapshot())
    const marked = reduce(replaced, liveMarker(3))
    expect(marked.currentRequests).toBeUndefined()
    expect(cards(marked)).toEqual(['a1'])
  })

  it('a markerless first frame with ids keeps the disk mark: a later marker still keeps no row', () => {
    const markerless: StructuredAgentSessionAction = {
      type: 'event',
      opensSubscription: true,
      event: {
        type: 'batch',
        sessionId: S,
        batch: {
          cursor: { epoch: 'epoch-a', sequence: 2 },
          items: [],
          removedItemIds: [],
          submissions: []
        },
        fence: 1,
        actionablePromptIds: ['a1']
      }
    }
    const later: StructuredAgentSessionAction = {
      type: 'event',
      event: {
        type: 'batch',
        sessionId: S,
        batch: {
          cursor: { epoch: 'epoch-a', sequence: 3 },
          items: [],
          removedItemIds: [],
          submissions: []
        },
        fence: 1,
        currentRequests: marker
      }
    }
    const opened = reduce(restored(), markerless)
    expect(opened.actionablePromptIds).toEqual(['a1'])
    const marked = reduce(opened, later)
    expect(marked.currentRequests).toEqual([])
    expect(cards(marked)).toEqual([])
    // The matching answer brings the card; the disk rows keep their mark until a host page.
    const answered = reduce(marked, { type: 'requests-complete', marker, items: [card] })
    expect(cards(answered)).toEqual(['a1'])
  })
})
