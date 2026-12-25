import { expect, it } from 'vitest'
import { resolveCopilotUserLaunchArgs } from '../../../../../../../copilot/copilot-acp-user-launch-args'
import { structuredAgentConfiguredArgs } from '../../../../../../../native-chat/agent-launch/structured-agent-configured-args'
import type { AgentLaunchChoices } from '../../../../../../../../shared/agent-launch/choices/agent-launch-choices'
import { agentLaunchSettingsMutationUpdates } from '../../../../../../../../shared/agent-launch/choices/agent-launch-settings'
import { resolveAgentStartupPlanInputs } from '../../../../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import {
  appliedSavedArguments,
  savedArgumentNames,
  terminalSavedArguments
} from './worker-saved-arguments'

const SAVED = [
  '--context',
  'default',
  '--allow-all-tools',
  '--additional-mcp-config={"headers":{"Authorization":"Bearer hunter2"}}',
  '--secret-env-vars',
  'API_KEY=hunter2',
  '-phunter2',
  '--Hunter2',
  '-----BEGIN PRIVATE KEY-----',
  '--',
  '--hunter'
]

it('names saved flags without ever returning a value', () => {
  expect(savedArgumentNames(SAVED)).toEqual([
    '--context',
    '--allow-all-tools',
    '--additional-mcp-config',
    '--secret-env-vars',
    '(redacted)',
    '(redacted)',
    '(redacted)'
  ])
})

it('leaves out flags a Copilot chat does not take', () => {
  expect(savedArgumentNames(resolveCopilotUserLaunchArgs(SAVED))).toEqual([
    '--context',
    '--additional-mcp-config',
    '--secret-env-vars'
  ])
  expect(savedArgumentNames(resolveCopilotUserLaunchArgs(['--allow-all-tools']))).toEqual([])
})

/** The receipt for a real settings save followed by the real terminal startup plan. */
function terminalReceipt(typedArguments: string, requested?: { model: string; effort?: string }) {
  const settings = {
    agentPermissionDefault: 'own' as const,
    agentDefaultArgs: {},
    agentLaunchChoices: {}
  }
  Object.assign(
    settings,
    agentLaunchSettingsMutationUpdates(
      settings,
      { type: 'user-arguments', agent: 'copilot', value: typedArguments },
      'linux'
    )
  )
  const { agentLaunchChoices: choices }: { agentLaunchChoices: AgentLaunchChoices } = settings
  const plan = buildAgentStartupPlan({
    ...resolveAgentStartupPlanInputs({
      agent: 'copilot',
      settings,
      platform: 'linux',
      isRemote: false,
      shell: undefined,
      sessionOptions: requested
    }),
    prompt: '',
    allowEmptyPromptLaunch: true
  })
  return terminalSavedArguments({
    saved: structuredAgentConfiguredArgs('copilot', settings, 'linux'),
    choices: choices.copilot,
    requested,
    launchedArgs: plan?.launchConfig.agentArgs ?? '',
    launchedOptions: plan?.sessionOptions
  })
}

it('reports a saved model and effort that settings lifted out of the Arguments text', () => {
  const both = '--model=old --reasoning-effort high'
  expect(terminalReceipt('')).toEqual([])
  expect(terminalReceipt(both)).toEqual(['--model', '--reasoning-effort'])
  expect(terminalReceipt('--model old --log-level debug')).toEqual(['--log-level', '--model'])
  // A different model drops the saved effort with the saved model; the same model keeps it.
  expect(terminalReceipt(both, { model: 'new' })).toEqual([])
  expect(terminalReceipt(both, { model: 'old' })).toEqual(['--reasoning-effort'])
  expect(terminalReceipt(both, { model: 'old', effort: 'low' })).toEqual([])
})

it('leaves the field out when the launch cannot account for a saved flag', () => {
  const saved = ['--model', 'old', '--log-level', 'debug']
  expect(terminalSavedArguments({ saved, launchedArgs: '--model old' })).toBeUndefined()
  expect(terminalSavedArguments({ saved, launchedArgs: '--log-level "debug' })).toBeUndefined()
  expect(
    terminalSavedArguments({ saved: [], choices: { model: 'old' }, launchedArgs: '' })
  ).toBeUndefined()
})

it("names a copy's own saved Arguments, not its base agent's", () => {
  const settings = {
    agentDefaultArgs: { copilot: '--context default' },
    agentCopies: [
      { id: 'copilot.work', name: 'Work', agent: 'copilot', args: '--secret-env-vars KEY' }
    ]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the function reads only the settings store.
  const runtime = {
    requireStore: () => ({ getSettings: () => settings })
  } as unknown as OrcaRuntimeService
  const names = (agentCopy?: string) =>
    appliedSavedArguments({
      runtime,
      agent: 'copilot',
      chat: true,
      requested: agentCopy ? { agentCopy } : undefined,
      terminal: undefined
    })
  expect(names()).toEqual(['--context'])
  expect(names('copilot.work')).toEqual(['--secret-env-vars'])
})
