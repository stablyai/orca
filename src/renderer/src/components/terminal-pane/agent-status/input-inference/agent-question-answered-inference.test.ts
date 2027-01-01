import { describe, expect, it, vi } from 'vitest'
import {
  pickParsedAgentStatusPayload,
  type AgentStatusEntry
} from '#shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  normalizeAgentStatusEvent,
  normalizeAgentStatusMetadata
} from '@/app-shell/ipc-events/agent-status/normalize-agent-status-event'
import { useAppStore } from '@/store'
import { createAgentInterruptInference } from './agent-interrupt-inference'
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
})

describe('custom Claude harness across window normalization, live row, and input inference', () => {
  it('preserves harness through IPC normalization, payload picking, and live entry building, and drives both inference helpers', () => {
    const paneKey = 'tab-custom:33333333-3333-4333-8333-333333333333'
    const ipcPayload: AgentStatusIpcPayload = {
      paneKey,
      tabId: 'tab-custom',
      worktreeId: 'wt-custom',
      connectionId: null,
      receivedAt: NOW,
      stateStartedAt: NOW,
      state: 'working',
      prompt: 'ship fix',
      agentType: 'work-claude',
      harness: 'claude',
      providerSession: { key: 'session_id', id: 'session', transcriptPath: '/session.jsonl' }
    }

    const normalized = normalizeAgentStatusEvent(ipcPayload)
    expect(normalized?.agentType).toBe('work-claude')
    expect(normalized?.harness).toBe('claude')
    if (!normalized) {
      throw new Error('Expected normalized status payload')
    }

    const picked = pickParsedAgentStatusPayload(normalized)
    expect(picked.agentType).toBe('work-claude')
    expect(picked.harness).toBe('claude')

    useAppStore
      .getState()
      .setAgentStatus(
        paneKey,
        normalized,
        undefined,
        { updatedAt: NOW, stateStartedAt: NOW },
        undefined,
        normalizeAgentStatusMetadata(ipcPayload)
      )
    const workingEntry = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    expect(workingEntry?.agentType).toBe('work-claude')
    expect(workingEntry?.harness).toBe('claude')

    // Single Esc while working is navigation for custom Claude (not sent as interrupt).
    const inferInterrupt = vi.fn()
    const interrupt = createAgentInterruptInference({
      paneKey,
      getStatusEntry: () => useAppStore.getState().agentStatusByPaneKey.get(paneKey),
      inferInterrupt,
      now: () => NOW
    })
    interrupt.observeInputIntent('plain-escape')
    expect(interrupt.flushPending()).toBe(false)
    expect(inferInterrupt).not.toHaveBeenCalled()

    // Single Esc on AskUserQuestion clears the wait using the custom agentType as baselineAgentType.
    useAppStore
      .getState()
      .setAgentStatus(
        paneKey,
        { ...normalized, state: 'waiting', toolName: 'AskUserQuestion' },
        undefined,
        { updatedAt: NOW + 1, stateStartedAt: NOW + 1 }
      )
    interrupt.observeInputIntent('plain-escape')
    interrupt.flushPending()
    expect(inferInterrupt).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey,
        baselineAgentType: 'work-claude',
        intent: 'plain-escape'
      })
    )
    interrupt.dispose()

    // Permission approval on custom Claude sends baselineAgentType as the custom agent id.
    useAppStore
      .getState()
      .setAgentStatus(paneKey, { ...normalized, state: 'waiting', toolName: 'Bash' }, undefined, {
        updatedAt: NOW + 2,
        stateStartedAt: NOW + 2
      })
    const inferQuestionAnswered = vi.fn()
    const questionInference = createAgentQuestionAnsweredInference({
      paneKey,
      getStatusEntry: () => useAppStore.getState().agentStatusByPaneKey.get(paneKey),
      inferQuestionAnswered,
      now: () => NOW + 2
    })
    questionInference.observeSentTerminalInput('1')
    expect(inferQuestionAnswered).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey,
        baselineAgentType: 'work-claude',
        claudePermissionApproval: true
      })
    )

    // An HTTP-status custom agent (no harness) is not treated as Claude in either helper.
    const httpPaneKey = 'tab-http:44444444-4444-4444-8444-444444444444'
    useAppStore
      .getState()
      .setAgentStatus(
        httpPaneKey,
        { state: 'working', prompt: 'build', agentType: 'web-agent' },
        undefined,
        { updatedAt: NOW, stateStartedAt: NOW }
      )
    const httpInterruptFn = vi.fn()
    const httpInterrupt = createAgentInterruptInference({
      paneKey: httpPaneKey,
      getStatusEntry: () => useAppStore.getState().agentStatusByPaneKey.get(httpPaneKey),
      inferInterrupt: httpInterruptFn,
      now: () => NOW
    })
    httpInterrupt.observeInputIntent('plain-escape')
    httpInterrupt.flushPending()
    expect(httpInterruptFn).toHaveBeenCalledWith(
      expect.objectContaining({
        paneKey: httpPaneKey,
        baselineAgentType: 'web-agent',
        intent: 'plain-escape'
      })
    )
    httpInterrupt.dispose()

    useAppStore
      .getState()
      .setAgentStatus(
        httpPaneKey,
        { state: 'waiting', prompt: 'build', agentType: 'web-agent', toolName: 'Bash' },
        undefined,
        { updatedAt: NOW + 1, stateStartedAt: NOW + 1 }
      )
    const httpApproveFn = vi.fn()
    createAgentQuestionAnsweredInference({
      paneKey: httpPaneKey,
      getStatusEntry: () => useAppStore.getState().agentStatusByPaneKey.get(httpPaneKey),
      inferQuestionAnswered: httpApproveFn,
      now: () => NOW + 1
    }).observeSentTerminalInput('1')
    expect(httpApproveFn).not.toHaveBeenCalled()
  })
})
