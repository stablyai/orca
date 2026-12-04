import { expect, it } from 'vitest'
import { AGENT_HOOK_BIRTH_ADMISSION } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { createAgentHookConsentService } from './agent-hook-consent-service'

function host(initial: Partial<GlobalSettings>) {
  let settings = initial
  const writes: Partial<GlobalSettings>[] = []
  const service = createAgentHookConsentService(
    {
      getSettings: () => settings,
      updateSettings: (updates) => {
        writes.push(updates)
        settings = { ...settings, ...updates }
      }
    },
    { shouldHydrateShellPath: false, active: true }
  )
  return { service, writes, settings: () => settings }
}

it('lets the first of two answers win and tells the second what the host already holds', async () => {
  const { service, writes, settings } = host({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
  const question = service.openQuestion('host-a')
  expect(question?.agents).toContain('claude')
  expect(service.openQuestion('host-b')?.id).not.toBe(question?.id)

  // Sent together, as two connected desktops would.
  const [first, second] = await Promise.all([
    service.answerQuestion('dont-ask-again'),
    service.answerQuestion('install-all')
  ])
  expect(first).toEqual({ outcome: 'answered', statuses: [] })
  expect(second).toEqual({
    outcome: 'already-answered',
    statuses: [],
    stored: { prompt: 'never', consent: {} }
  })
  expect(writes).toEqual([{ agentHookPrompt: 'never' }])
  expect(settings().agentHookPrompt).toBe('never')
  expect(service.openQuestion('host-a')).toBeNull()
})

it('changes nothing for an answer to a question the host no longer holds', async () => {
  const { service, writes } = host({ agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION })
  const pinned = { hostId: 'host-a', questionId: 'hq_someone-elses' }
  expect(await service.answerQuestion('dont-ask-again', undefined, pinned)).toEqual({
    outcome: 'question-changed',
    statuses: []
  })
  expect(writes).toEqual([])
})

it('holds no question and takes no answer on a host that already used Orca', async () => {
  for (const settings of [{}, { agentHookAdmission: { version: 1, state: 'new' } as const }]) {
    const { service, writes } = host(settings)
    expect(service.openQuestion('host-a')).toBeNull()
    for (const choice of ['install', 'install-all', 'not-now', 'dont-ask-again'] as const) {
      expect(await service.answerQuestion(choice, 'claude')).toBeNull()
    }
    expect(writes).toEqual([])
  }
})

it('takes no answer for an agent the host is not asking about', async () => {
  const { service, writes } = host({
    agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
    disabledTuiAgents: ['claude']
  })
  expect(service.openQuestion('host-a')?.agents).not.toContain('claude')
  for (const choice of ['install', 'install-all', 'dont-ask-again'] as const) {
    expect(await service.answerQuestion(choice, 'claude', undefined, true)).toMatchObject({
      outcome: 'already-answered',
      statuses: []
    })
  }
  expect(writes).toEqual([])
})
