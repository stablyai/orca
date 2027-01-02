import { describe, expect, it } from 'vitest'
import {
  markStructuredStatePartial,
  reduceStructuredChatState,
  resumableStructuredCursor,
  storedStructuredAgentSessionState,
  storedStructuredCopy
} from './mobile-native-chat-transcript-writer'
import type { StoredStructuredChatTranscript } from './mobile-native-chat-transcript-store'

function copy(allAgentRows: boolean): StoredStructuredChatTranscript {
  return {
    kind: 'structured',
    savedAt: 1,
    journal: {
      epoch: 'e1',
      cursor: { epoch: 'e1', sequence: 40 },
      fence: 1,
      items: [],
      submissions: [],
      hasOlder: true
    },
    ...(allAgentRows ? { allAgentRows: true as const } : {})
  }
}

describe('stored structured copy row scope', () => {
  it('never resumes a copy that may lack subagent rows, through actions that keep its page', () => {
    const restored = storedStructuredAgentSessionState(copy(false))
    expect(resumableStructuredCursor(restored)).toBeNull()
    const loading = reduceStructuredChatState(restored, { type: 'loading' }, 2)
    expect(loading).not.toBe(restored)
    expect(resumableStructuredCursor(loading)).toBeNull()
    // Re-saving it on a host that sends every agent's rows must not launder the missing rows.
    expect(storedStructuredCopy(loading, 3, true).allAgentRows).toBeUndefined()
  })

  it('keeps a state read without every agent rows partial after the host starts sending them', () => {
    const read = storedStructuredAgentSessionState(copy(true))
    markStructuredStatePartial(read)
    const reconnecting = reduceStructuredChatState(read, { type: 'loading' }, 2)
    expect(resumableStructuredCursor(reconnecting)).toBeNull()
    expect(storedStructuredCopy(reconnecting, 3, true).allAgentRows).toBeUndefined()
  })

  it('resumes a copy read with every agent rows at its cursor', () => {
    const restored = storedStructuredAgentSessionState(copy(true))
    expect(resumableStructuredCursor(restored)).toEqual({ epoch: 'e1', sequence: 40 })
    expect(storedStructuredCopy(restored, 3, true).allAgentRows).toBe(true)
    expect(storedStructuredCopy(restored, 3, false).allAgentRows).toBeUndefined()
  })
})
