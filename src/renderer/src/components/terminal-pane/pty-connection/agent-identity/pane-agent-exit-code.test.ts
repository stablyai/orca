import { describe, expect, it } from 'vitest'
import { createPaneAgentExitCode } from './pane-agent-exit-code'

describe('createPaneAgentExitCode', () => {
  it('reports a launched agent code through its own command start, but not a later shell command code', () => {
    const tracker = createPaneAgentExitCode()
    tracker.agentLaunched()
    tracker.commandStarted(false)
    tracker.commandFinished(1)
    expect(tracker.forPublish({ shellForeground: true })).toBe(1)

    tracker.commandStarted(false)
    tracker.commandFinished(2)
    expect(tracker.forPublish({ shellForeground: true })).toBeNull()
  })

  it('keeps a Ctrl+Z code through a shell command that starts and finishes before the read settles', () => {
    const tracker = createPaneAgentExitCode()
    tracker.agentLaunched()
    tracker.commandStarted(false)
    expect(tracker.forPublish({ agent: 'claude', shellForeground: false })).toBeNull()
    tracker.commandFinished(148)
    tracker.commandStarted(false)
    expect(tracker.forPublish({ agent: null, shellForeground: false })).toBeNull()
    tracker.commandFinished(0)
    expect(tracker.forPublish({ agent: null, shellForeground: true })).toBe(148)
  })
})
