import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  buildAcceptedAgentPromptDelivery,
  type AgentPromptActivity
} from './agent-prompt-submission-verification'

const dshHooks = vi.hoisted(() => ({ installed: true }))
vi.mock('../../../dsh/dsh-turn-start-hook-status', () => ({
  areLocalDshHooksInstalled: async () => dshHooks.installed
}))

const PANE_KEY = 'tab-dsh:33333333-3333-4333-8333-333333333333'

const idle: AgentPromptActivity = {
  generation: 1,
  permissionSequence: 0,
  workingSequence: 0,
  explicitWorkingStartedAt: null,
  outputSequence: 0,
  status: 'idle'
}

type RuntimeInternals = {
  registerPty: (ptyId: string, worktreeId: string) => void
  issuePtyHandle: (pty: unknown) => void
  ptysById: Map<string, { ptyId: string; launchAgent?: string; incarnationId?: string | null }>
  handles: Map<string, unknown>
  restoredOrchestrationAuthorityByPtyId: Map<string, { paneKey?: string }>
}

// A dsh pane whose UserPromptSubmit hook fires on Enter only when hookOnEnter is set.
function createDshRuntime(hookOnEnter: boolean) {
  const rows: AgentStatusIpcPayload[] = []
  const runtime = new OrcaRuntimeService(undefined, undefined, {
    getAgentStatusSnapshotForPane: () => rows,
    getPublicAgentStatusSnapshotForPane: () => rows
  })
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      if (data === '\r' && hookOnEnter) {
        rows.splice(0, rows.length, {
          paneKey: PANE_KEY,
          agentType: 'dsh',
          state: 'working',
          connectionId: null,
          prompt: '',
          receivedAt: Date.now(),
          stateStartedAt: Date.now()
        })
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'dsh',
    getSize: () => ({ cols: 120, rows: 40 })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as RuntimeInternals
  internals.registerPty('pty-1', 'wt-1')
  const pty = internals.ptysById.get('pty-1')!
  pty.launchAgent = 'dsh'
  pty.incarnationId = 'inc-1'
  internals.issuePtyHandle(pty)
  internals.restoredOrchestrationAuthorityByPtyId.set('pty-1', { paneKey: PANE_KEY })
  const [handle] = internals.handles.keys() as IterableIterator<string>
  return { runtime, handle }
}

describe('dsh worker brief receipt (#60465)', () => {
  beforeEach(() => {
    dshHooks.installed = true
  })

  it('builds a dsh receipt that still owes a turn start', () => {
    const { settlementAgent, inputAccepted } = buildAcceptedAgentPromptDelivery({
      requestId: 'req-1',
      foregroundAgent: null,
      launchAgent: 'dsh',
      processIncarnation: 'inc-1',
      generation: 1,
      baseline: idle,
      submit: { pastedAt: 1, renderWait: 'quiet', enteredAt: 2 },
      observesDshTurnStart: true
    })
    expect(settlementAgent).toBe('dsh')
    expect(inputAccepted).toMatchObject({ provider: 'dsh', observation: 'supported' })
    expect(inputAccepted.stages).toEqual(['input_accepted'])
  })

  it.each([
    { hookOnEnter: true, stages: ['input_accepted', 'turn_started'] },
    { hookOnEnter: false, stages: ['input_accepted'] }
  ])(
    'reports turn_started only when the dsh hook sees the brief (hook fires: $hookOnEnter)',
    async ({ hookOnEnter, stages }) => {
      const { runtime, handle } = createDshRuntime(hookOnEnter)
      try {
        const sent = await runtime.sendTerminalAgentPrompt(handle, 'Run pwd and report it.', {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 200,
          requestId: 'req-dsh'
        })
        expect(sent.prompt).toMatchObject({ provider: 'dsh', observation: 'supported', stages })
      } finally {
        await runtime.onPtyExit('pty-1', 0)
      }
    }
  )

  // #61718: without the bridge no turn start can arrive, so the receipt must not wait for one.
  it('keeps the unsupported receipt when the dsh hook bridge is not installed', async () => {
    dshHooks.installed = false
    const { runtime, handle } = createDshRuntime(false)
    try {
      const sent = await runtime.sendTerminalAgentPrompt(handle, 'Run pwd and report it.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 200,
        requestId: 'req-dsh-no-hooks'
      })
      expect(sent.prompt).toMatchObject({
        provider: 'unsupported',
        observation: 'unsupported',
        stages: ['input_accepted']
      })
    } finally {
      await runtime.onPtyExit('pty-1', 0)
    }
  })
})
