import { describe, expect, it } from 'vitest'
import { withBotHomePins } from './bot-home-snapshot'

const HOME = 'home-session'

function rows(sidePinned: boolean | undefined) {
  return {
    tabs: [
      { type: 'agent-session', id: 'home', sessionId: HOME, isPinned: false },
      { type: 'agent-session', id: 'side', sessionId: 'side-session', isPinned: sidePinned },
      { type: 'terminal', id: 'term' }
    ]
  }
}

const pins = (result: { tabs: readonly { id: string; isPinned?: boolean }[] }) =>
  Object.fromEntries(result.tabs.map((tab) => [tab.id, tab.isPinned]))

describe('withBotHomePins', () => {
  it("keeps a side chat the host's window pinned, so clients keep it out of bulk closes", () => {
    expect(pins(withBotHomePins(rows(true), HOME))).toEqual({
      home: true,
      side: true,
      term: undefined
    })
  })

  it('spells out an unpinned side chat so a client clears its stale pin', () => {
    expect(pins(withBotHomePins(rows(undefined), HOME)).side).toBe(false)
    expect(pins(withBotHomePins(rows(false), HOME)).side).toBe(false)
  })

  it('returns the same result when every agent row already says its pin', () => {
    const settled = {
      tabs: [
        { type: 'agent-session', id: 'home', sessionId: HOME, isPinned: true },
        { type: 'agent-session', id: 'side', sessionId: 'side-session', isPinned: true }
      ]
    }
    expect(withBotHomePins(settled, HOME)).toBe(settled)
  })
})
