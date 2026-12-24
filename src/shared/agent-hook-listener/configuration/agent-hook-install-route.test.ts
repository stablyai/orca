import { isAgentStatusHooksEnabledForAgent } from './agent-status-hooks-setting'
import { expect, expectTypeOf, it } from 'vitest'
import {
  agentHookSettingsForOtherHost,
  isAgentHookInstallAllowed,
  parseAgentHookConsent,
  parseAgentHookRoute,
  type AgentHookConsentGlobalSettings
} from './agent-hook-consent'

const born = { version: 2, state: 'new' } as const
const answers: AgentHookConsentGlobalSettings[] = [
  {},
  { agentHookConsent: { claude: 'declined' } },
  { agentHookConsent: { claude: 'granted' } },
  { agentHookPrompt: 'never' },
  { agentHookPrompt: 'all', agentHookConsent: { claude: 'declined' } }
]

it.each([
  ['no birth record', undefined],
  ['a marker from an install-by-default build', { version: 1, state: 'new' } as const],
  ['an earlier candidate stamp', { version: 1, state: 'candidate' } as const]
])('installs by default for a profile with %s, whatever answers it holds', (_name, admission) => {
  for (const answer of answers) {
    expect(
      isAgentHookInstallAllowed({ ...answer, agentHookAdmission: admission }, 'claude', true)
    ).toBe(true)
  }
})

it('ignores every answer and birth record while consent is off', () => {
  for (const answer of answers) {
    const settings = { ...answer, agentHookAdmission: born }
    expect(isAgentHookInstallAllowed(settings, 'claude')).toBe(true)
  }
})

it('installs for a new profile only after Install or Install for all', () => {
  const allowed = (answer: AgentHookConsentGlobalSettings, agent = 'claude') =>
    isAgentHookInstallAllowed({ ...answer, agentHookAdmission: born }, agent, true)
  expect(allowed({})).toBe(false)
  expect(allowed({}, 'gemini')).toBe(false)
  expect(allowed({ agentHookPrompt: 'never' })).toBe(false)
  expect(allowed({ agentHookConsent: { claude: 'declined' } })).toBe(false)
  expect(allowed({ agentHookConsent: { claude: 'granted' } })).toBe(true)
  expect(allowed({ agentHookConsent: { claude: 'granted' } }, 'codex')).toBe(false)
  // Install for all covers an agent added later, but never one the user removed.
  expect(allowed({ agentHookPrompt: 'all' }, 'codex')).toBe(true)
  expect(allowed({ agentHookPrompt: 'all' }, 'gemini')).toBe(true)
  expect(allowed({ agentHookPrompt: 'all', agentHookConsent: { claude: 'declined' } })).toBe(false)
  // Per-launch plugins write no user config, so they need no answer.
  expect(allowed({}, 'opencode')).toBe(true)
})

it('keeps only well-formed consent fields from disk', () => {
  expect(parseAgentHookRoute({ agentHookAdmission: born, agentHookPrompt: 'all' })).toEqual({
    agentHookAdmission: born,
    agentHookPrompt: 'all'
  })
  expect(
    parseAgentHookRoute({
      agentHookAdmission: { version: 1, state: 'new' },
      agentHookPrompt: 'yes'
    })
  ).toEqual({})
  expect(parseAgentHookRoute('not settings')).toEqual({})
  expect(
    parseAgentHookConsent({
      gemini: 'granted',
      claude: 'declined',
      opencode: 'granted',
      codex: 'yes'
    })
  ).toEqual({
    gemini: 'granted',
    claude: 'declined'
  })
  expect(parseAgentHookConsent('not consent')).toEqual({})
})

it("never applies this computer's new-profile record to a WSL guest, SSH host or paired host", () => {
  // An existing profile's settings pass through untouched, as the same object.
  for (const admission of [undefined, { version: 1, state: 'candidate' } as const]) {
    const existing = {
      agentHookAdmission: admission,
      agentHookConsent: { claude: 'declined' } as const
    }
    const existingForGuest = agentHookSettingsForOtherHost(existing, true)
    expect(existingForGuest).toBe(existing)
    expectTypeOf(existingForGuest.agentHookConsent).toEqualTypeOf<{ readonly claude: 'declined' }>()
  }
  const nullForGuest = agentHookSettingsForOtherHost(null, true)
  expect(nullForGuest).toBeNull()
  expectTypeOf(nullForGuest).toEqualTypeOf<null>()
  expectTypeOf(agentHookSettingsForOtherHost(undefined, true)).toEqualTypeOf<undefined>()
  // A new profile that has not answered still leaves the other host on its own default.
  const forGuest = agentHookSettingsForOtherHost({ agentHookAdmission: born }, true)
  expectTypeOf(forGuest.agentHookAdmission).toEqualTypeOf<typeof born | undefined>()
  expect(isAgentHookInstallAllowed(forGuest, 'claude', true)).toBe(true)
  expect(isAgentHookInstallAllowed({ agentHookAdmission: born }, 'claude', true)).toBe(false)
})

it('never widens a damaged selection and resolves teams through Claude', () => {
  const record = { version: 3, phase: 'settled' }
  const settings = parseAgentHookRoute({
    agentHookAdmission: {
      ...record,
      selectedHookIds: ['claude-agent-teams', 'claude', 'pi', 'unknown', false]
    }
  })
  expect(settings.agentHookAdmission).toEqual({ ...record, selectedHookIds: ['claude', 'pi'] })
  expect(isAgentStatusHooksEnabledForAgent(settings, 'claude-agent-teams')).toBe(true)
  expect(
    isAgentStatusHooksEnabledForAgent(
      { ...settings, disabledTuiAgents: ['claude'] },
      'claude-agent-teams'
    )
  ).toBe(false)
  expect(isAgentStatusHooksEnabledForAgent(settings, 'pi')).toBe(true)
  expect(isAgentStatusHooksEnabledForAgent(settings, 'codex')).toBe(false)
  for (const selectedHookIds of [null, 'codex', [], ['invented']]) {
    const parsed = parseAgentHookRoute({ agentHookAdmission: { ...record, selectedHookIds } })
    expect(isAgentStatusHooksEnabledForAgent(parsed, 'codex')).toBe(false)
  }
  expect(
    isAgentStatusHooksEnabledForAgent(parseAgentHookRoute({ agentHookAdmission: record }), 'codex')
  ).toBe(true)
})

it('retains automatic off only with an explicitly disabled master', () => {
  const record = { version: 3, phase: 'awaiting_launch' }
  const agentHookAdmission = { ...record, autoOff: true }
  expect(
    parseAgentHookRoute({ agentHookAdmission, agentStatusHooksEnabled: false }).agentHookAdmission
  ).toEqual(agentHookAdmission)
  expect(
    parseAgentHookRoute({ agentHookAdmission, agentStatusHooksEnabled: true }).agentHookAdmission
  ).toEqual(record)
  expect(parseAgentHookRoute({ agentHookAdmission }).agentHookAdmission).toEqual(record)
})
