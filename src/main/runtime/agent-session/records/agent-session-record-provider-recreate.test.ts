import { describe, expect, it } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { buildProviderSwitchHandoff } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import {
  canRestorePreviousProviderHandleChain,
  commitAgentSessionProviderSwitch,
  isProviderHandoffBoundaryIntact,
  recreateAgentSessionProviderSession
} from './agent-session-record-provider-switch'

const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/home/user/.claude' }
const CODEX_HOME = { variable: 'CODEX_HOME', path: '/home/user/.codex' }

describe('recreating a provider session', () => {
  it('never leaves the dead session restorable, even after switching away and back', () => {
    const released = agentSessionLeaseFixture({
      ownerProcess: null,
      claimStatus: 'released',
      provenHandleLinkId: null
    })
    const dead = {
      ...agentSessionRecordFixture(released),
      permissionMode: 'default',
      options: { model: 'opus' }
    }

    const recreated = recreateAgentSessionProviderSession(dead, {
      accountHome: CLAUDE_HOME,
      boundaryOperationId: 'recreate:5000:claude',
      carryContext: true,
      now: 5_000
    })
    expect(recreated.provider).toBe('claude')
    expect(recreated.options).toEqual({ model: 'opus' })
    expect(recreated.permissionMode).toBe('default')
    expect(recreated.providerHandleChain).toEqual([])
    expect(recreated.providerContextBoundary).toEqual({
      operationId: 'recreate:5000:claude',
      afterFence: 8,
      clearedAt: 5_000
    })
    expect(recreated.providerHandoff).toEqual({
      fromProvider: 'claude',
      toProvider: 'claude',
      switchedAt: 5_000,
      switchBoundaryOperationId: 'recreate:5000:claude',
      contextRequired: true
    })
    expect(isProviderHandoffBoundaryIntact(recreated)).toBe(true)
    expect(canRestorePreviousProviderHandleChain(recreated, 'claude', CLAUDE_HOME)).toBe(false)

    // Switch to Codex before sending, the way the host commits a switch, then back to Claude.
    const toCodex = commitAgentSessionProviderSwitch(recreated, {
      provider: 'codex',
      accountHome: CODEX_HOME,
      handoff: buildProviderSwitchHandoff({
        record: recreated,
        previousHandoff: recreated.providerHandoff,
        fromProvider: 'claude',
        targetProvider: 'codex',
        switchBoundaryOperationId: 'switch:6000:codex',
        now: 6_000
      }),
      switchBoundaryOperationId: 'switch:6000:codex',
      now: 6_000
    })
    expect(canRestorePreviousProviderHandleChain(toCodex, 'claude', CLAUDE_HOME)).toBe(false)
    const backToClaude = commitAgentSessionProviderSwitch(toCodex, {
      provider: 'claude',
      accountHome: CLAUDE_HOME,
      restorePrevious: true,
      now: 7_000
    })
    expect(backToClaude.providerHandleChain).toEqual([])
  })
})
