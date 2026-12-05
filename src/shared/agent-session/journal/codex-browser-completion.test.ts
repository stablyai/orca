import { describe, expect, it } from 'vitest'
import {
  projectStructuredAgentSessionStatusSummary,
  projectStructuredItemsToNativeChat
} from '../view/structured-agent-session-projection'
import { latestStructuredAgentSessionAssistantMessage } from '../requests/structured-agent-session-latest-request'
import { agentJournalItemKey } from './agent-session-journal-item-key'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import {
  CODEX_BROWSER_COMPLETION_PRESENTATION,
  codexBrowserCompletionTitle
} from './codex-browser-completion'

const MARKER = '::browser-complete{title="Checked the browser settings"}'

let ordinal = 0
function codexMessage(
  text: string,
  role: 'assistant' | 'user' = 'assistant',
  itemId = agentJournalItemKey({
    provider: 'codex',
    threadId: 't',
    turnId: 'u',
    ordinal: ++ordinal
  })
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: ordinal,
    observedAt: 0,
    body: { kind: 'message', role, state: 'completed', blocks: [{ type: 'text', text }] }
  }
}

describe('codexBrowserCompletionTitle', () => {
  it('reads the title of an item that is exactly one marker', () => {
    expect(codexBrowserCompletionTitle(codexMessage(MARKER))).toBe('Checked the browser settings')
    expect(codexBrowserCompletionTitle(codexMessage(`${MARKER}\n`))).toBe(
      'Checked the browser settings'
    )
    const legacy = agentJournalItemKey({
      provider: 'legacy',
      agent: 'codex',
      sessionId: 's',
      recordId: 'r'
    })
    expect(codexBrowserCompletionTitle(codexMessage(MARKER, 'assistant', legacy))).toBe(
      'Checked the browser settings'
    )
  })

  it('ignores prose, examples, users, other agents and empty titles', () => {
    const claude = agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'x' })
    for (const item of [
      codexMessage(`Done. ${MARKER}`),
      codexMessage(`${MARKER}\nThe page loaded.`),
      codexMessage(` ${MARKER}`),
      codexMessage(['```text', MARKER, '```'].join('\n')),
      codexMessage('::browser-complete{title=""}'),
      codexMessage(MARKER, 'user'),
      codexMessage(MARKER, 'assistant', claude)
    ]) {
      expect(codexBrowserCompletionTitle(item)).toBeNull()
    }
  })
})

describe('Codex browser completion surfaces', () => {
  it('renders an exact marker as a browser activity row and leaves prose unchanged', () => {
    const prose = `I opened the page. ${MARKER}`
    const rows = projectStructuredItemsToNativeChat([codexMessage(MARKER), codexMessage(prose)])
    expect(rows.map(({ role, blocks }) => ({ role, blocks }))).toEqual([
      {
        role: 'system',
        blocks: [
          {
            type: 'text',
            text: 'Checked the browser settings',
            presentation: CODEX_BROWSER_COMPLETION_PRESENTATION
          }
        ]
      },
      { role: 'assistant', blocks: [{ type: 'text', text: prose }] }
    ])
  })

  it('previews the reply before the marker, never the raw marker', () => {
    const items = [codexMessage('Check my settings', 'user'), codexMessage('All set.')]
    items.push(codexMessage(MARKER))
    expect(latestStructuredAgentSessionAssistantMessage(items)).toBe('All set.')
    // Status preview, notifications and the resume record all read this summary field.
    expect(projectStructuredAgentSessionStatusSummary(items).lastAssistantMessage).toBe('All set.')
  })
})
