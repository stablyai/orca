import { describe, expect, it } from 'vitest'
import type { LaunchTuiIdleRuntime } from './antigravity-announcement-dismiss'
import { waitForCarriedWorkerReady } from './carried-worker-prompt-readiness'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitResult
} from './terminal-wait-results'

const UNUSED_LAUNCH_RUNTIME: LaunchTuiIdleRuntime = {
  parts: {
    agents: {
      readLaunchedAgentForeground: async () => {
        throw new Error('unexpected readLaunchedAgentForeground')
      }
    },
    input: {
      waitForTerminal: async () => {
        throw new Error('unexpected waitForTerminal')
      },
      sendTerminal: async () => {
        throw new Error('unexpected sendTerminal')
      }
    },
    output: { subscribeToTerminalData: () => () => {} },
    queries: {
      readTerminal: async () => {
        throw new Error('unexpected readTerminal')
      }
    },
    records: { getTerminalPtyIdForHandle: () => null }
  }
}

describe('terminal wait results', () => {
  it('reports condition-level observedState while keeping status process-level', () => {
    expect(
      buildPtyTerminalWaitResult('term_1', 'tui-idle', {
        connected: true,
        lastExitCode: null,
        lastExitCause: null
      })
    ).toEqual({
      handle: 'term_1',
      condition: 'tui-idle',
      satisfied: true,
      observedState: 'tui-idle',
      status: 'running',
      exitCode: null
    })

    expect(
      buildPtyTerminalWaitBlockedResult(
        'term_1',
        'tui-idle',
        { connected: true, lastExitCode: null, lastExitCause: null },
        'codex-cwd-prompt'
      )
    ).toEqual({
      handle: 'term_1',
      condition: 'tui-idle',
      satisfied: false,
      observedState: 'codex-cwd-prompt',
      status: 'running',
      exitCode: null,
      blockedReason: 'codex-cwd-prompt'
    })

    expect(
      buildPtyTerminalWaitResult('term_1', 'exit', {
        connected: false,
        lastExitCode: 0,
        lastExitCause: { kind: 'exited', exitCode: 0 }
      })
    ).toEqual({
      handle: 'term_1',
      condition: 'exit',
      satisfied: true,
      observedState: 'exited',
      status: 'exited',
      exitCode: 0,
      exitCause: { kind: 'exited', exitCode: 0 }
    })

    expect(
      buildPtyTerminalWaitResult('term_1', 'exit', {
        connected: false,
        lastExitCode: null,
        lastExitCause: null
      })
    ).toEqual({
      handle: 'term_1',
      condition: 'exit',
      satisfied: true,
      observedState: 'unknown',
      status: 'unknown',
      exitCode: null
    })
  })

  it('populates observedState when carried worker readiness settles from a fetched brief', async () => {
    await expect(
      waitForCarriedWorkerReady(
        UNUSED_LAUNCH_RUNTIME,
        'term_worker',
        { hasFetchedBrief: () => true, onBriefFetched: () => () => {} },
        1_000
      )
    ).resolves.toEqual({
      handle: 'term_worker',
      condition: 'tui-idle',
      satisfied: true,
      observedState: 'tui-idle',
      status: 'running',
      exitCode: null
    })
  })
})
