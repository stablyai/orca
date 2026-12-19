import { expect, expectTypeOf, it } from 'vitest'
import {
  agentHookSettingsForOtherHost,
  isAgentHookInstallAllowed,
  parseAgentHookConsent,
  parseAgentHookRoute,
  type AgentHookConsentGlobalSettings,
  type AgentHookConsentTarget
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
