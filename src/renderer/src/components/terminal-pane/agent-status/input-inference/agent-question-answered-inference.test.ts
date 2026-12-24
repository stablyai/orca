import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { createAgentQuestionAnsweredInference } from './agent-question-answered-inference'

const NOW = 1_000_000

function permissionWait(overrides: Partial<AgentStatusEntry> = {}): AgentStatusEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the inference reads only these fields.
  return {
    state: 'waiting',
    agentType: 'claude',
    toolName: 'Bash',
    prompt: 'clean up',
    updatedAt: NOW,
    stateStartedAt: NOW,
    ...overrides
  } as AgentStatusEntry
}

function setup(entry: AgentStatusEntry | undefined) {
  const inferQuestionAnswered = vi.fn()
  const current = { entry }
  const inference = createAgentQuestionAnsweredInference({
    paneKey: 'tab:leaf',
    getStatusEntry: () => current.entry,
    inferQuestionAnswered,
    now: () => NOW
  })
  return { inference, inferQuestionAnswered, current }
}

describe('Claude permission approval inference', () => {
  it.each(['1', '\r'])('treats %j on a permission dialog as Yes', (key) => {
    const { inference, inferQuestionAnswered } = setup(permissionWait())
    inference.observeSentTerminalInput(key)
    expect(inferQuestionAnswered).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: 'tab:leaf',
        claudePermissionApproval: true
      })
    )
  })

  it.each(['2', '3'])('leaves %j alone, since it can be No', (key) => {
    const { inference, inferQuestionAnswered } = setup(permissionWait())
    inference.observeSentTerminalInput(key)
    expect(inferQuestionAnswered).not.toHaveBeenCalled()
  })

  // Arrows, Claude's j/k and ctrl+n, Tab, a user rebind, or Esc may all have moved to or picked No.
  it.each(['\x1b[B', 'j', 'k', '\x0e', '\t', '\x1b'])(
    'reads neither Enter nor 1 as Yes after %j',
    (key) => {
      const { inference, inferQuestionAnswered } = setup(permissionWait())
      inference.observeSentTerminalInput(key)
      inference.observeSentTerminalInput('\r')
      inference.observeSentTerminalInput('1')
      expect(inferQuestionAnswered).not.toHaveBeenCalled()
    }
  )

  it('ignores terminal-generated reports such as focus events', () => {
    const { inference, inferQuestionAnswered } = setup(permissionWait())
    inference.observeSentTerminalInput('\x1b[I')
    inference.observeSentTerminalInput('\x1b[12;4R')
    inference.observeSentTerminalInput('\r')
    expect(inferQuestionAnswered).toHaveBeenCalledTimes(1)
  })

  it('answers a dialog once', () => {
    const { inference, inferQuestionAnswered } = setup(permissionWait())
    inference.observeSentTerminalInput('\r')
    inference.observeSentTerminalInput('\r')
    expect(inferQuestionAnswered).toHaveBeenCalledTimes(1)
  })

  it('reads the first key of the next permission dialog afresh', () => {
    const { inference, inferQuestionAnswered, current } = setup(permissionWait())
    inference.observeSentTerminalInput('\x1b[B')
    current.entry = permissionWait({
      stateStartedAt: NOW + 1,
      updatedAt: NOW + 1
    })
    inference.observeSentTerminalInput('\r')
    expect(inferQuestionAnswered).toHaveBeenCalledTimes(1)
  })

  it('sends nothing while Claude is working', () => {
    const { inference, inferQuestionAnswered } = setup(permissionWait({ state: 'working' }))
    inference.observeSentTerminalInput('\r')
    inference.observeSentTerminalInput('1')
    expect(inferQuestionAnswered).not.toHaveBeenCalled()
  })

  it('keeps AskUserQuestion answers on the question path', () => {
    const { inference, inferQuestionAnswered } = setup(
      permissionWait({ toolName: 'AskUserQuestion' })
    )
    inference.observeSentTerminalInput('\r')
    expect(inferQuestionAnswered).toHaveBeenCalledTimes(1)
    expect(inferQuestionAnswered.mock.calls[0][0]).not.toHaveProperty('claudePermissionApproval')
  })
})
