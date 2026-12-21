import { expect, expectTypeOf, it } from 'vitest'
import {
  AGENT_HOOK_BIRTH_ADMISSION,
  AGENT_HOOK_WRITE_TARGETS,
  agentHookSettingsForOtherHost,
  isAgentHookInstallAllowed,
  isAgentHookWriteAllowed,
  parseAgentHookAdmission,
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

it('enforces the v3 write predicate across mixed modes, CLI-only agents, overrides, and aliases', () => {
  const cliOnly = new Set([
    'openclaude',
    'qoder',
    'amp',
    'command-code',
    'muse',
    'zcode',
    'jcode',
    'prime-agent'
  ])
  expect(AGENT_HOOK_WRITE_TARGETS).toHaveLength(29)

  // Waiting denies every hook target including CLI-only and Claude teams.
  const waiting = {
    agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION,
    agentDefaultSurface: 'terminal' as const
  }
  for (const target of [...AGENT_HOOK_WRITE_TARGETS, 'claude-agent-teams']) {
    expect(isAgentHookWriteAllowed(waiting, target)).toBe(false)
  }

  // Resolved Chat default allows CLI-only agents (even with bogus overrides) and explicit CLI overrides; qoder-cn has Chat.
  const chatWithOverrides = {
    agentHookAdmission: { version: 3, phase: 'awaiting_launch' } as const,
    agentDefaultSurface: 'chat' as const,
    nativeChatProviders: { claude: false, 'mimo-code': false, openclaude: true }
  }
  for (const target of AGENT_HOOK_WRITE_TARGETS) {
    const expected = cliOnly.has(target) || target === 'claude' || target === 'mimo-code'
    expect(isAgentHookWriteAllowed(chatWithOverrides, target), target).toBe(expected)
  }
  expect(isAgentHookWriteAllowed(chatWithOverrides, 'qoder-cn')).toBe(false)
  expect(isAgentHookWriteAllowed(chatWithOverrides, 'claude-agent-teams')).toBe(true)
  expect(
    isAgentHookWriteAllowed(
      { ...chatWithOverrides, disabledTuiAgents: ['claude'] },
      'claude-agent-teams'
    )
  ).toBe(false)
  expect(
    isAgentHookWriteAllowed({ ...chatWithOverrides, agentStatusHooksEnabled: false }, 'openclaude')
  ).toBe(false)

  // Resolved terminal default denies only Chat-overridden Chat-capable targets.
  const terminalWithOverride = {
    agentHookAdmission: { version: 3, phase: 'settled' } as const,
    agentDefaultSurface: 'terminal' as const,
    nativeChatProviders: { codex: true, opencode: true, 'qoder-cn': true }
  }
  expect(isAgentHookWriteAllowed(terminalWithOverride, 'codex')).toBe(false)
  expect(isAgentHookWriteAllowed(terminalWithOverride, 'opencode')).toBe(false)
  expect(isAgentHookWriteAllowed(terminalWithOverride, 'qoder-cn')).toBe(false)
  expect(isAgentHookWriteAllowed(terminalWithOverride, 'claude')).toBe(true)

  // Old, absent, malformed, and other-host-stripped records follow main (always return true).
  for (const admission of [
    undefined,
    { version: 1, state: 'new' } as const,
    { version: 2, state: 'new' } as const
  ]) {
    expect(
      isAgentHookWriteAllowed(
        { agentHookAdmission: admission, agentDefaultSurface: 'chat' },
        'claude'
      )
    ).toBe(true)
  }
  expect(parseAgentHookAdmission({ version: 3, phase: 'bogus' })).toBeUndefined()
  expect(parseAgentHookRoute({ agentHookAdmission: { version: 3, phase: 'bogus' } })).toEqual({})
  const stripped = agentHookSettingsForOtherHost(waiting)
  expect(isAgentHookWriteAllowed(stripped, 'claude')).toBe(true)
})
