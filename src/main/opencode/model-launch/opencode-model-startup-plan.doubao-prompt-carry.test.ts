// Regression for the acceptance-round defect: `planStartupWithPromptCandidate` dropped
// `workerAdapterModulePath` when re-invoking `buildAgentStartupPlan`, so env-carrier agents
// (doubao) fail-closed their prompt-riding plan and worker-start silently fell back to a RAW
// interactive launch — the task never reached the adapter/CLI stdin protocol.
//
// This suite exercises the REAL production call chain: `resolveAgentStartupPlanInputs` from a
// realistic settings slice (cmd override, like a configured wrapper) and
// `planExecutionHostStartupWithPromptCandidate`, whose adapter path comes from the real
// `resolveDoubaoWorkerAdapterModule()` (source-tree sibling walk) — no test-injected adapter path.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveAgentStartupPlanInputs } from '../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { AgentStartupPlanInputs } from '../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import {
  planExecutionHostStartupWithPromptCandidate
} from './opencode-model-startup-plan'
import { planStartupWithPromptCandidate } from '../../../shared/agent-launch/startup/startup-line-prompt-carry'
import { resolveDoubaoWorkerAdapterModule } from '../../agent-launch/doubao-worker-adapter-module'

let cwd: string
const OVERRIDE = 'node "C:/agents/fake-doubao-cli.mjs"'
const PROMPT = 'acceptance managed workerStart dispatch — byte exact, keep whitespace '

function inputsFor(agent: TuiAgent, override = OVERRIDE): AgentStartupPlanInputs {
  return resolveAgentStartupPlanInputs({
    agent,
    settings: { agentCmdOverrides: { [agent]: override } },
    platform: 'win32',
    isRemote: false,
    shell: 'powershell',
    suppressStartupUpdatePrompt: true
  })
}

async function planFor(agent: TuiAgent, hostProvesAgentInFront = false) {
  return planExecutionHostStartupWithPromptCandidate({
    inputs: inputsFor(agent),
    cwd,
    prompt: PROMPT,
    host: { shellName: 'powershell', provesAgentInFront: hostProvesAgentInFront }
  })
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'doubao-prompt-carry-'))
})

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true })
})

describe('worker-start prompt carry reaches env-carrier agents through the real resolver', () => {
  it('doubao: the production resolver feeds the adapter launch, the prompt rides the carrier env byte-exact', async () => {
    const adapter = resolveDoubaoWorkerAdapterModule()
    expect(adapter, 'source-tree resolver must locate doubao-worker-adapter.mjs').toBeTruthy()
    const { plan, promptCarried } = await planFor('doubao')
    expect(plan).toBeTruthy()
    expect(promptCarried).toBe(true)
    expect(plan!.followupPrompt).toBeNull()
    expect(plan!.launchCommand).toContain('doubao-worker-adapter.mjs')
    expect(plan!.launchCommand).not.toContain('fake-doubao-cli.mjs')
    expect(plan!.env?.ORCA_DOUBAO_PREFILL).toBe(PROMPT)
    expect(plan!.env?.ORCA_DOUBAO_CLI).toBe(OVERRIDE)
  })

  it('doubao: with foreground proof the carry rule still holds (fixed-length carrier line)', async () => {
    const { plan, promptCarried } = await planFor('doubao', true)
    expect(plan).toBeTruthy()
    expect(promptCarried).toBe(true)
    expect(plan!.launchCommand).toContain('doubao-worker-adapter.mjs')
    expect(plan!.env?.ORCA_DOUBAO_PREFILL).toBe(PROMPT)
  })

  it('non-env-carrier agents keep their prompt injection mode unchanged', async () => {
    const override = 'codex --flags'
    const { plan, promptCarried } = await planExecutionHostStartupWithPromptCandidate({
      inputs: inputsFor('codex', override),
      cwd,
      prompt: PROMPT,
      host: { shellName: 'powershell', provesAgentInFront: false }
    })
    expect(plan).toBeTruthy()
    expect(promptCarried).toBe(true)
    expect(plan!.launchCommand).toContain('codex')
    expect(plan!.launchCommand).not.toContain('doubao-worker-adapter.mjs')
    expect(plan!.env?.ORCA_DOUBAO_PREFILL).toBeUndefined()
  })

  it('fail-closed semantics survive: a broken adapter refuses the launch instead of dropping the task', async () => {
    const previous = process.env.ORCA_WORKER_ADAPTER_PATH
    process.env.ORCA_WORKER_ADAPTER_PATH = join(cwd, 'does-not-exist.mjs.txt')
    try {
      const adapter = resolveDoubaoWorkerAdapterModule()
      expect(adapter).toBeNull()
      const { plan, promptCarried } = await planFor('doubao')
      // An env-carrier agent can only take its task through the plan: an empty-prompt plan would
      // launch the CLI without it while the caller recorded the input as carried.
      expect(promptCarried).toBe(false)
      expect(plan).toBeNull()
    } finally {
      if (previous === undefined) {
        delete process.env.ORCA_WORKER_ADAPTER_PATH
      } else {
        process.env.ORCA_WORKER_ADAPTER_PATH = previous
      }
    }
  })

  it('a refused env-carrier plan never becomes an empty interactive launch', () => {
    const offered = planStartupWithPromptCandidate(
      { ...inputsFor('doubao'), workerAdapterModulePath: null },
      PROMPT,
      { shellName: 'powershell', provesAgentInFront: false }
    )
    expect(offered).toEqual({ plan: null, promptCarried: false })
  })

  it('an interactive agent still launches when its prompt cannot ride the line', () => {
    // Only env-carrier agents must refuse: every other agent's caller can deliver the prompt
    // after start, so its empty-prompt fallback stays available.
    const offered = planStartupWithPromptCandidate(
      { ...inputsFor('claude'), workerAdapterModulePath: null },
      PROMPT,
      { shellName: 'powershell', provesAgentInFront: false }
    )
    expect(offered.plan).toBeTruthy()
  })
})
