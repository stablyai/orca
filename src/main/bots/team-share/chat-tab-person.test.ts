// Tab writes, chat closes and workspace deletes ask whose a chat is on every profile, including one
// that never loaded or created an orchestration database: that must read as an empty one, not throw.
import { describe, expect, it } from 'vitest'
import { chatPersonOf } from './chat-tab-person'

describe('chatPersonOf without an orchestration database', () => {
  it("is the owner's, and never opens or creates the database", () => {
    const sources = {
      getOrchestrationDb: () => {
        throw new Error('The orchestration database is still loading. Try again.')
      },
      getExistingOrchestrationDb: () => null,
      listAutomationRuns: () => [],
      showAutomation: () => {
        throw new Error('gone')
      }
    }
    expect(chatPersonOf(sources, [], 'orca-session-1')).toEqual({ starter: 'owner', tab: 'owner' })
  })
})
