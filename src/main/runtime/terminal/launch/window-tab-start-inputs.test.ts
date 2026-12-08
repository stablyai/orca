import { describe, expect, it, vi } from 'vitest'
import { markAgentLaunchesClosedByUser } from '../../../agent-launch/agent-launch-pane-attachment'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import type { AgentLaunchPaneVerdict } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { startWindowTabWithInputs, type WindowTabCreateOptions } from './window-tab-start-inputs'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
vi.mock('../../rpc/methods/agent-launch/agent-launch-intent-resolution', () => ({
  resolveUnlaunchedIntent: async () => ({
    intent: { agent: 'claude', target: { kind: 'existing', worktree: 'wt' } }
  })
}))

const pane = { worktreeId: 'wt', tabId: 'tab-1', leafId: '00000000-0000-4000-8000-000000000001' }

type Step = 'plan-fails' | 'before-dispatch' | 'after-dispatch' | 'exited' | 'closed'

/** A create that fails as main's does: both failure writers ask what the pane shows. */
async function failWindowTabStart(step: Step): Promise<{
  verdicts: AgentLaunchPaneVerdict[]
  shown: unknown[]
  thrown: unknown
}> {
  const verdicts: AgentLaunchPaneVerdict[] = []
  const shown: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the launch reads only these members.
  const runtime = {
    planAgentPaneLaunch: async (_: string, opts: WindowTabCreateOptions) => {
      if (step === 'plan-fails') {
        throw new Error('agent_unconfigured')
      }
      return opts
    },
    reportAgentLaunchPaneVerdict: (_: unknown, verdict: AgentLaunchPaneVerdict) => {
      verdicts.push(verdict)
    },
    getTerminalHandleForPaneKey: () => null
  } as unknown as OrcaRuntimeService
  const create = async (opts: WindowTabCreateOptions): Promise<RuntimeTerminalCreate> => {
    let error: unknown = opts.startFailure ?? new Error('spawn ENOENT')
    try {
      if (!opts.startFailure) {
        if (step === 'closed') {
          markAgentLaunchesClosedByUser(pane.worktreeId, { kind: 'tab', tabId: pane.tabId })
        }
        if (step !== 'before-dispatch') {
          opts.onBeforeProviderSpawn?.()
        }
        if (step === 'exited') {
          error = new Error('agent_session_exited_during_start')
        }
      }
    } catch (refusal) {
      error = refusal
    }
    shown.push(opts.startFailureShown?.(error), opts.startFailureShown?.(error))
    throw error
  }
  const thrown = await startWindowTabWithInputs(
    {
      runtime,
      store: null,
      pasteDraft: () => {},
      draftNotPasted: () => {}
    },
    pane,
    { agentLaunch: { launch: { agent: 'claude', target: { kind: 'existing', worktree: 'wt' } } } },
    create
  ).catch((error: unknown) => error)
  return { verdicts, shown, thrown }
}

const refused = expect.objectContaining({ message: AGENT_LAUNCH_PANE_REFUSED_CODE })

describe('startWindowTabWithInputs agent launch failures', () => {
  it.each([
    ['the plan fails', 'plan-fails', { kind: 'not-started', code: 'agent_unconfigured' }],
    ['create fails before the provider spawn', 'before-dispatch', { kind: 'not-started' }],
    ['create fails after the provider spawn', 'after-dispatch', { kind: 'unconfirmed' }],
    [
      'the agent exits during start',
      'exited',
      { kind: 'not-started', code: 'agent_session_exited_during_start' }
    ]
  ] as const)('%s: one verdict, and the pane shows only the typed refusal', async (_, step, v) => {
    const { verdicts, shown, thrown } = await failWindowTabStart(step)
    expect(verdicts).toEqual([expect.objectContaining(v)])
    expect(shown).toEqual([refused, refused])
    expect(thrown).toEqual(refused)
  })

  it('a pane the user closed shows nothing and reports no verdict', async () => {
    const { verdicts, shown } = await failWindowTabStart('closed')
    expect(verdicts).toEqual([])
    expect(shown).toEqual([null, null])
  })
})
