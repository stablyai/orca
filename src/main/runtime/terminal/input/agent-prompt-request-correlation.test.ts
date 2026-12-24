import { describe, expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import type { AgentStatusStoreView } from '../../sidebar-inputs/workspace-facts/workspace-activity-facts-producer'

class CorrelationRuntimeHarness extends OrcaRuntimeService {
  registerHarnessRequest(
    ptyId: string,
    generation: number,
    requestId: string,
    baselineWorkingSequence: number,
    baselineExplicitWorkingStartedAt: number | null
  ): void {
    this.registerAgentPromptRequest(
      ptyId,
      generation,
      requestId,
      baselineWorkingSequence,
      baselineExplicitWorkingStartedAt
    )
  }

  acceptHarnessTurnStart(
    ptyId: string,
    generation: number,
    requestId: string,
    baselineWorkingSequence: number,
    baselineExplicitWorkingStartedAt: number | null,
    workingStartedAt: number
  ): boolean {
    return this.acceptAgentPromptTurnStart(
      ptyId,
      generation,
      requestId,
      baselineWorkingSequence,
      baselineExplicitWorkingStartedAt,
      { kind: 'hook', workingStartedAt }
    )
  }
}

describe('AgentPromptRequestCorrelation', () => {
  it('allows later hook turn starts after an earlier stalled request claims its recorded turn', () => {
    const correlation = new AgentPromptRequestCorrelation()
    correlation.register('pty-1', {
      generation: 1,
      requestId: 'old',
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: null
    })
    correlation.recordHookTurnStart('pty-1', 1, 1_000)

    correlation.register('pty-1', {
      generation: 1,
      requestId: 'brief',
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: 1_000
    })

    expect(
      correlation.acceptTurnStart('pty-1', 1, 'brief', 0, 1_000, {
        kind: 'hook',
        workingStartedAt: 2_000
      })
    ).toBe(true)
  })

  it('keeps older idle requests queued so a later request never steals the first lifecycle or hook turn', () => {
    const correlation = new AgentPromptRequestCorrelation()
    correlation.register('pty-lifecycle', {
      generation: 1,
      requestId: 'A',
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: null
    })
    correlation.register('pty-lifecycle', {
      generation: 1,
      requestId: 'B',
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: null
    })

    expect(
      correlation.acceptTurnStart('pty-lifecycle', 1, 'B', 0, null, {
        kind: 'lifecycle',
        workingSequence: 1
      })
    ).toBe(false)
    expect(
      correlation.acceptTurnStart('pty-lifecycle', 1, 'A', 0, null, {
        kind: 'lifecycle',
        workingSequence: 1
      })
    ).toBe(true)

    correlation.register('pty-hook', {
      generation: 1,
      requestId: 'H1',
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: null
    })
    correlation.register('pty-hook', {
      generation: 1,
      requestId: 'H2',
      baselineWorkingSequence: 0,
      baselineExplicitWorkingStartedAt: null
    })

    expect(
      correlation.acceptTurnStart('pty-hook', 1, 'H2', 0, null, {
        kind: 'hook',
        workingStartedAt: 1_000
      })
    ).toBe(false)
    expect(
      correlation.acceptTurnStart('pty-hook', 1, 'H2', 0, null, {
        kind: 'hook',
        workingStartedAt: 2_000
      })
    ).toBe(true)
  })

  it('pushes enriched hook working starts from attachAgentStatusStore into runtime correlation', () => {
    const runtime = new CorrelationRuntimeHarness(null)
    const paneKey = 'tab_1:11111111-1111-4111-8111-111111111111'
    runtime.registerPty('pty-1', 'repo_1::C:\\Users\\alice\\repo', null, {
      tabId: 'tab_1',
      leafId: '11111111-1111-4111-8111-111111111111',
      terminalHandle: 'term_1',
      freshSpawn: true
    })

    const listeners: ((row: EnrichedAgentHookEventPayload) => void)[] = []
    const store: AgentStatusStoreView = {
      getStatusSnapshot: () => [],
      getStatusSnapshotForPane: () => [],
      subscribeStatusRowMutations: () => () => undefined,
      subscribeStatusFreshness: () => () => undefined,
      subscribeEnrichedStatus: (listener) => {
        listeners.push(listener)
        return () => {
          const index = listeners.indexOf(listener)
          if (index !== -1) {
            listeners.splice(index, 1)
          }
        }
      }
    }
    const detach = runtime.attachAgentStatusStore(store)
    try {
      const generation = runtime.getTerminalPromptRequestBinding('term_1').generation
      runtime.registerHarnessRequest('pty-1', generation, 'old', 0, null)

      for (const listener of listeners) {
        listener({
          paneKey,
          terminalHandle: 'term_1',
          connectionId: null,
          receivedAt: 1_050,
          stateStartedAt: 1_000,
          payload: {
            state: 'working',
            prompt: 'start',
            mainAgent: { state: 'working', stateStartedAt: 1_000 }
          }
        })
      }

      runtime.registerHarnessRequest('pty-1', generation, 'brief', 0, 1_000)
      expect(runtime.acceptHarnessTurnStart('pty-1', generation, 'brief', 0, 1_000, 2_000)).toBe(
        true
      )
    } finally {
      detach()
    }
  })
})
