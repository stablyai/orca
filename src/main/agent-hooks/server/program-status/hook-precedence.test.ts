import { describe, expect, it } from 'vitest'
import {
  HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS,
  programStatusHookYieldEndsAt
} from './hook-precedence'
import type { EnrichedAgentHookEventPayload } from '../server-types'
import type { ParsedAgentStatusPayload } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentSubagentSnapshot } from '../../../../shared/agent-status/contracts/agent-status-subagent-snapshot'

function hookRow(
  agentType: string,
  state: 'working' | 'waiting' | 'done',
  receivedAt = 10_000,
  subagents?: AgentSubagentSnapshot[]
): EnrichedAgentHookEventPayload {
  return {
    paneKey: 'pane-1',
    connectionId: null,
    receivedAt,
    stateStartedAt: receivedAt,
    observation: {
      origin: 'hook',
      observedAt: receivedAt,
      authorityId: 'auth-1',
      incarnation: 1,
      revision: 1
    },
    payload: { agentType, state, prompt: 'run command', ...(subagents ? { subagents } : {}) }
  }
}

const runningChild: AgentSubagentSnapshot = { id: 'child-1', state: 'working', startedAt: 1 }
const piProgramDone: ParsedAgentStatusPayload = {
  agentType: 'pi',
  state: 'done',
  prompt: '',
  mainAgent: { state: 'done', outcome: 'success', stateStartedAt: 5_000 }
}

describe('programStatusHookYieldEndsAt', () => {
  it('yields immediately when Antigravity reports OSC 7501 waiting over a working PreToolUse hook', () => {
    expect(
      programStatusHookYieldEndsAt(hookRow('antigravity', 'working', 10_000), {
        agentType: 'antigravity',
        state: 'waiting',
        prompt: ''
      })
    ).toBeUndefined()
  })

  it('lets Copilot’s failed turn end a working hook row at once, but not its successful one', () => {
    const ended = (outcome: 'failure' | 'success') =>
      programStatusHookYieldEndsAt(hookRow('copilot', 'working', 10_000), {
        agentType: 'copilot',
        state: 'done',
        prompt: '',
        mainAgent: { state: 'done', outcome, stateStartedAt: 11_000 }
      })
    expect(ended('failure')).toBeUndefined()
    expect(ended('success')).toBe(10_000 + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS)
  })

  it('keeps the silence window for other agents and for Antigravity done reports', () => {
    expect(
      programStatusHookYieldEndsAt(hookRow('claude', 'working', 10_000), {
        agentType: 'claude',
        state: 'waiting',
        prompt: ''
      })
    ).toBe(10_000 + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS)
    expect(
      programStatusHookYieldEndsAt(hookRow('antigravity', 'working', 10_000), {
        agentType: 'antigravity',
        state: 'done',
        prompt: ''
      })
    ).toBe(10_000 + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS)
  })

  // Pi-family extensions withhold agent_end while children run, so a held hook row lists them instead of a done lead.
  it.each(['pi', 'omp'])(
    'keeps a held %s row whose roster lists live children over a lapsed child hold',
    (agentType) => {
      expect(
        programStatusHookYieldEndsAt(
          hookRow(agentType, 'working', 10_000, [runningChild]),
          { ...piProgramDone, agentType },
          undefined,
          undefined,
          true
        )
      ).toBe(Infinity)
    }
  )

  it('keeps the silence fallback for a program-reported done and for Pi rows a lapse cannot outrank', () => {
    const fallback = 10_000 + HOOK_SILENCE_BEFORE_PROGRAM_STATUS_FALLBACK_MS
    const lapsedOver = (row: EnrichedAgentHookEventPayload, done = piProgramDone) =>
      programStatusHookYieldEndsAt(row, done, undefined, undefined, true)
    expect(
      programStatusHookYieldEndsAt(hookRow('pi', 'working', 10_000, [runningChild]), piProgramDone)
    ).toBe(fallback)
    expect(lapsedOver(hookRow('pi', 'working', 10_000, [{ ...runningChild, state: 'idle' }]))).toBe(
      fallback
    )
    expect(lapsedOver(hookRow('pi', 'waiting', 10_000, [runningChild]))).toBe(fallback)
    expect(
      lapsedOver(hookRow('pi', 'working', 10_000, [runningChild]), {
        ...piProgramDone,
        agentType: 'claude'
      })
    ).toBe(fallback)
    // Other hooks publish a held lead as mainAgent; their unheld rows keep the lost-Stop fallback.
    expect(
      lapsedOver(hookRow('dsh', 'working', 10_000, [runningChild]), {
        ...piProgramDone,
        agentType: 'dsh'
      })
    ).toBe(fallback)
  })
})
