import { describe, expect, it } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { botViewFeed } from './bot-view-feed'

let sequence = 0
function item(body: AgentJournalItemBody): AgentJournalRenderItem {
  sequence += 1
  return { itemId: `i${sequence}`, revision: 1, body, sequence, observedAt: sequence }
}
function said(
  role: 'user' | 'assistant',
  text: string,
  extra: Partial<AgentJournalMessageItem> = {}
): AgentJournalRenderItem {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role,
    blocks: [{ type: 'text', text }],
    ...extra
  }
  return item(body)
}
function tool(
  name: string,
  state: AgentJournalToolCallItem['state'] = 'completed'
): AgentJournalRenderItem {
  return item({ kind: 'tool-call', name, input: {}, state })
}

describe('botViewFeed', () => {
  it('keeps what the owner and the agent said, and folds a run of tools into one line', () => {
    const feed = botViewFeed([
      said('user', 'Compare three pricing pages'),
      tool('WebSearch'),
      tool('WebSearch'),
      tool('Bash', 'running'),
      said('assistant', 'Vercel done; see [Pricing pages](item:3).')
    ])
    expect(feed.map((entry) => entry.kind)).toEqual(['user', 'tools', 'agent'])
    expect(feed[2]).toMatchObject({ text: 'Vercel done; see Pricing pages.' })
    expect(feed[1]).toMatchObject({
      tools: [
        { name: 'WebSearch', count: 2 },
        { name: 'Bash', count: 1 }
      ],
      running: true
    })
  })

  it('leaves out agent mail, Orca’s own turns and the quiet marker', () => {
    const feed = botViewFeed([
      said('user', '[Agent mail] worker finished', {
        from: { kind: 'agent', senders: [], orchestration: null }
      }),
      said('user', AGENT_SESSION_RESTART_WORK_CONTINUATION_MESSAGE),
      said('user', '[Request interrupted by user for tool use]'),
      said('user', 'Welcome', { origin: 'bot-created' }),
      said('assistant', 'NO_REPLY'),
      said('user', 'Typed here', { typedBy: { by: 'host' } }),
      said('user', 'From Slack: ship it?', { origin: 'connector' })
    ])
    expect(feed.map((entry) => entry.kind !== 'tools' && entry.text)).toEqual([
      'Typed here',
      'From Slack: ship it?'
    ])
  })

  it('shows only the newest entries', () => {
    const feed = botViewFeed(
      Array.from({ length: 20 }, (_, index) => said('assistant', `line ${index}`)),
      3
    )
    expect(feed.map((entry) => entry.kind === 'agent' && entry.text)).toEqual([
      'line 17',
      'line 18',
      'line 19'
    ])
  })
})
