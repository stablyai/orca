import { describe, expect, it } from 'vitest'
import {
  agentSessionFailureFact,
  isSubmissionRejectionKind,
  readWholeAgentSessionFailureFact
} from './agent-session-failure'
import {
  agentSessionFailureSentence,
  agentSessionFailureWords
} from './agent-session-failure-words'

// Shipped host English: journal rows already hold these exact words, and readers match them exactly.
const SHIPPED_RESTORED_WITH_HISTORY =
  "Antigravity couldn't reopen its earlier session, so this chat continues in a new conversation that includes its earlier messages."
// Byte-identical to the UX-approved text, which trims design S2 ("out-of-date" to "outdated",
// "that includes" to "with"); every other test reads it from the shared copy.
const MCP_REPLACEMENT =
  "This chat's saved conversation may have an outdated MCP server setup, so it continues in a new conversation with its earlier messages."

describe('session loss row words', () => {
  it('keeps the shipped restored-with-history English unchanged', () => {
    const row = agentSessionFailureWords(agentSessionFailureFact('sessionRestoredWithHistory'), {
      surface: 'row',
      agentName: 'Antigravity'
    })
    expect(row.text).toBe(SHIPPED_RESTORED_WITH_HISTORY)
    expect(row.failure).toEqual({ kind: 'sessionRestoredWithHistory' })
  })

  it('words a deliberate MCP replacement without claiming a reopen failed or naming the agent', () => {
    const fact = agentSessionFailureFact('sessionReplacedForMcpServers')
    const row = agentSessionFailureWords(fact, { surface: 'row', agentName: 'Antigravity' })
    expect(row.text).toBe(MCP_REPLACEMENT)
    expect(row.failure).toEqual({ kind: 'sessionReplacedForMcpServers' })
    // No placeholder, so an unnamed agent reads the same sentence.
    expect(agentSessionFailureSentence(fact, 'row')).toBe(row.text)
  })

  it('reports the replacement only as a status row, never as a rejected message', () => {
    expect(isSubmissionRejectionKind('sessionReplacedForMcpServers')).toBe(false)
    expect(() =>
      agentSessionFailureWords(
        // @ts-expect-error the rejection overload admits submission kinds only
        agentSessionFailureFact('sessionReplacedForMcpServers'),
        { surface: 'rejection' }
      )
    ).toThrow('cannot reject a message')
  })

  it('reads the new kind whole and drops a kind this build does not know', () => {
    expect(readWholeAgentSessionFailureFact({ kind: 'sessionReplacedForMcpServers' })).toEqual({
      kind: 'sessionReplacedForMcpServers'
    })
    // How a reader older than a fact's kind meets it: no fact, so it shows the host words.
    expect(readWholeAgentSessionFailureFact({ kind: 'someFutureKind' })).toBeUndefined()
  })
})
