import { describe, expect, it } from 'vitest'
import { claudeHarnessTurnTitle } from './claude-harness-turn-title'

describe('claudeHarnessTurnTitle', () => {
  it('returns null for teammate status JSON reports', () => {
    const idle =
      '<teammate-message teammate_id="worker">{"type":"idle_notification","from":"worker"}</teammate-message>'
    const shutdown =
      '<teammate-message teammate_id="lead">{"type":"shutdown_request","requestId":"req-1"}</teammate-message>'

    expect(claudeHarnessTurnTitle(idle)).toBeNull()
    expect(claudeHarnessTurnTitle(shutdown)).toBeNull()
  })

  it('skips leading status and blank envelopes to use the first real message body', () => {
    const combined = [
      '<teammate-message teammate_id="worker">{"type":"idle_notification","from":"worker"}</teammate-message>',
      '<teammate-message teammate_id="lead">   </teammate-message>',
      '<teammate-message teammate_id="lead">Investigate the flaky login test</teammate-message>'
    ].join('\n')

    expect(claudeHarnessTurnTitle(combined)).toBe('Investigate the flaky login test')
  })

  it('keeps non-status JSON bodies, agent messages, and slash commands', () => {
    const nonStatusJson = '<teammate-message>{"status":"ok","count":3}</teammate-message>'
    const agentMessage = '<agent-message>Run the integration suite</agent-message>'
    const slashCommand = '<command-name>/review</command-name><command-args>PR #42</command-args>'

    expect(claudeHarnessTurnTitle(nonStatusJson)).toBe('{"status":"ok","count":3}')
    expect(claudeHarnessTurnTitle(agentMessage)).toBe('Run the integration suite')
    expect(claudeHarnessTurnTitle(slashCommand)).toBe('/review PR #42')
  })
})
