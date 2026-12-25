import { describe, expect, it } from 'vitest'
import { resolveAgentStartupPlanInputs } from '../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { TUI_AGENT_CONFIG } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { buildExecutionHostAgentStartupPlan } from './opencode-model-startup-plan'

const REFERENCE = '@a.ts '

/** The draft a paired host's terminal.createAgentSession launches a native-prefill agent with. */
async function hostDraft(agent: TuiAgent, prompt: string): Promise<string | undefined> {
  const plan = await buildExecutionHostAgentStartupPlan({
    inputs: resolveAgentStartupPlanInputs({
      agent,
      settings: {},
      platform: 'darwin',
      isRemote: true,
      shell: 'posix'
    }),
    cwd: '/tmp/repo',
    prompt,
    promptDelivery: 'draft'
  })
  const envVar = TUI_AGENT_CONFIG[agent].draftPromptEnvVar
  return envVar ? plan?.env?.[envVar] : plan?.launchCommand.match(/'([^']*)'$/)?.[1]
}

describe('paired host draft launch keeps the separator after an unsent reference', () => {
  it.each(['claude', 'openclaude', 'pi', 'omp'] as const)('%s', async (agent) => {
    expect(await hostDraft(agent, REFERENCE)).toBe(REFERENCE)
  })

  it('still refuses a blank draft and still trims a submitted prompt', async () => {
    expect(await hostDraft('pi', '   ')).toBeUndefined()
    const submitted = await buildExecutionHostAgentStartupPlan({
      inputs: resolveAgentStartupPlanInputs({
        agent: 'claude',
        settings: {},
        platform: 'darwin',
        isRemote: true,
        shell: 'posix'
      }),
      cwd: '/tmp/repo',
      prompt: REFERENCE
    })
    expect(submitted?.launchCommand).not.toContain(REFERENCE)
  })
})
