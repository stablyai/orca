import { expect, expectTypeOf, it } from 'vitest'
import {
  agentHookBirthAdmission,
  agentHookSettingsForOtherHost,
  isAgentHookConsentProfile,
  isAgentHookInstallAllowed,
  isKnownAgentHookAdmission,
  parseAgentHookConsent,
  parseAgentHookRoute,
  readAgentHookRolloutV1,
  type AgentHookConsentGlobalSettings,
  type AgentHookConsentTarget
} from './agent-hook-consent'

const born = agentHookBirthAdmission('treatment')
const control = agentHookBirthAdmission('control')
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
  ['an earlier candidate stamp', { version: 1, state: 'candidate' } as const],
  ['a control-arm birth record', control],
  ['a bare v2 record without a rollout arm', { version: 2, state: 'new' } as const],
  [
    'a malformed rollout arm parsed from disk',
    parseAgentHookRoute({ agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'bogus' } })
      .agentHookAdmission
  ]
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
  // Agents that write only into Orca-owned folders stay allowed without an answer.
  expect(allowed({}, 'mimo-code')).toBe(true)
  expect(allowed({}, 'unknown-agent')).toBe(true)
})

it('applies grant, decline, all, never and separate OpenCode versions to the five plugin agents', () => {
  const allowed = (answer: AgentHookConsentGlobalSettings, agent: string) =>
    isAgentHookInstallAllowed({ ...answer, agentHookAdmission: born }, agent, true)
  const pluginAgents: readonly AgentHookConsentTarget[] = [
    'opencode',
    'opencode2',
    'pi',
    'omp',
    'prime-agent'
  ]
  for (const agent of pluginAgents) {
    expect(allowed({}, agent)).toBe(false)
    expect(allowed({ agentHookPrompt: 'never' }, agent)).toBe(false)
    expect(allowed({ agentHookConsent: { [agent]: 'declined' } }, agent)).toBe(false)
    expect(allowed({ agentHookConsent: { [agent]: 'granted' } }, agent)).toBe(true)
    expect(allowed({ agentHookPrompt: 'all' }, agent)).toBe(true)
    expect(
      allowed({ agentHookPrompt: 'all', agentHookConsent: { [agent]: 'declined' } }, agent)
    ).toBe(false)
  }
  expect(allowed({ agentHookConsent: { opencode: 'granted' } }, 'opencode2')).toBe(false)
  expect(allowed({ agentHookConsent: { opencode2: 'granted' } }, 'opencode')).toBe(false)
  expect(
    allowed({ agentHookPrompt: 'all', agentHookConsent: { opencode: 'declined' } }, 'opencode2')
  ).toBe(true)
  expect(
    allowed({ agentHookPrompt: 'all', agentHookConsent: { opencode2: 'declined' } }, 'opencode')
  ).toBe(true)
})

it('keeps only well-formed consent fields and rollout arms from disk', () => {
  expect(parseAgentHookRoute({ agentHookAdmission: born, agentHookPrompt: 'all' })).toEqual({
    agentHookAdmission: born,
    agentHookPrompt: 'all'
  })
  expect(parseAgentHookRoute({ agentHookAdmission: control })).toEqual({
    agentHookAdmission: control
  })
  expect(
    parseAgentHookRoute({
      agentHookAdmission: { version: 2, state: 'new' }
    })
  ).toEqual({})
  expect(
    parseAgentHookRoute({
      agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'bogus' }
    })
  ).toEqual({})
  expect(
    parseAgentHookRoute({
      agentHookAdmission: { version: 1, state: 'new' },
      agentHookPrompt: 'yes'
    })
  ).toEqual({})
  expect(parseAgentHookRoute('not settings')).toEqual({})

  expect(isKnownAgentHookAdmission(born)).toBe(true)
  expect(isKnownAgentHookAdmission(control)).toBe(true)
  expect(isKnownAgentHookAdmission({ version: 2, state: 'new' })).toBe(true)
  expect(isKnownAgentHookAdmission({ version: 1, state: 'candidate' })).toBe(true)
  expect(isKnownAgentHookAdmission({ version: 2, state: 'new', rolloutV1: 'bogus' })).toBe(false)
  expect(isKnownAgentHookAdmission({ version: 2, state: 'new', rolloutV1: null })).toBe(false)
  expect(isKnownAgentHookAdmission({ version: 2, state: 'new', rolloutV1: 1 })).toBe(false)

  expect(readAgentHookRolloutV1({ agentHookAdmission: born })).toBe('treatment')
  expect(readAgentHookRolloutV1({ agentHookAdmission: control })).toBe('control')
  expect(readAgentHookRolloutV1({ agentHookAdmission: { version: 2, state: 'new' } })).toBe(
    'unassigned'
  )
  expect(
    readAgentHookRolloutV1(
      parseAgentHookRoute({ agentHookAdmission: { version: 2, state: 'new', rolloutV1: 'bogus' } })
    )
  ).toBe('unassigned')
  expect(isAgentHookConsentProfile({ agentHookAdmission: born }, true)).toBe(true)
  expect(isAgentHookConsentProfile({ agentHookAdmission: control }, true)).toBe(false)

  expect(
    parseAgentHookConsent({
      gemini: 'granted',
      claude: 'declined',
      opencode: 'granted',
      opencode2: 'declined',
      pi: 'granted',
      omp: 'declined',
      'prime-agent': 'granted',
      'mimo-code': 'granted',
      codex: 'yes',
      unknown: 'granted'
    })
  ).toEqual({
    gemini: 'granted',
    claude: 'declined',
    opencode: 'granted',
    opencode2: 'declined',
    pi: 'granted',
    omp: 'declined',
    'prime-agent': 'granted'
  })
  expect(parseAgentHookConsent('not consent')).toEqual({})
})

it("never applies this computer's new-profile record to a WSL guest, SSH host or paired host", () => {
  // An existing profile without an admission passes through untouched, as the same object.
  const existing = {
    agentHookAdmission: undefined,
    agentHookConsent: { claude: 'declined' } as const
  }
  const existingForGuest = agentHookSettingsForOtherHost(existing, true)
  expect(existingForGuest).toBe(existing)
  expectTypeOf(existingForGuest.agentHookConsent).toEqualTypeOf<{ readonly claude: 'declined' }>()

  const nullForGuest = agentHookSettingsForOtherHost(null, true)
  expect(nullForGuest).toBeNull()
  expectTypeOf(nullForGuest).toEqualTypeOf<null>()
  expectTypeOf(agentHookSettingsForOtherHost(undefined, true)).toEqualTypeOf<undefined>()

  // Any admission (treatment, control, or legacy) is stripped independently of arm and switch state.
  for (const admission of [born, control, { version: 1, state: 'candidate' } as const]) {
    for (const active of [false, true]) {
      const stripped = agentHookSettingsForOtherHost({ agentHookAdmission: admission }, active)
      expect(stripped.agentHookAdmission).toBeUndefined()
    }
  }
  const forGuest = agentHookSettingsForOtherHost({ agentHookAdmission: born }, true)
  expectTypeOf(forGuest.agentHookAdmission).toEqualTypeOf<typeof born | undefined>()
  expect(isAgentHookInstallAllowed(forGuest, 'claude', true)).toBe(true)
  expect(isAgentHookInstallAllowed({ agentHookAdmission: born }, 'claude', true)).toBe(false)
})
