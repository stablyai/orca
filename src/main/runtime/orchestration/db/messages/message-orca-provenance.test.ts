import { describe, expect, it } from 'vitest'
import { callerMailProvenance } from './message-orca-provenance'

describe("Orca's own senders", () => {
  it('open each sender only to its own kind of mail', () => {
    const senders = {
      'orca:items': 'item-mail',
      'orca:side-chat': 'side-chat-notice',
      'orca:questions': 'question-answer'
    } as const
    const marks = [
      undefined,
      'bot-request',
      'item-mail',
      'side-chat-notice',
      'question-answer'
    ] as const
    for (const [from, own] of Object.entries(senders)) {
      for (const orcaAuthored of marks) {
        const write = () => callerMailProvenance({ from, orcaAuthored })
        if (orcaAuthored === own) {
          expect(write).not.toThrow()
        } else {
          expect(write).toThrow(/Orca's own sender/)
        }
      }
    }
    expect(() =>
      callerMailProvenance({ from: 'orca:other', orcaAuthored: 'item-mail' })
    ).not.toThrow()
  })
})
