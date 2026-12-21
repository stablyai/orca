import { expect, expectTypeOf, it } from 'vitest'
import {
  AGENT_HOOK_CONSENT_TARGETS,
  agentHookMasterOffPatchFromResults,
  agentHookMasterOffPendingPatch,
  agentHookMasterOnPatch,
  agentHookSettingsForOtherHost,
  hasValidAgentHookConsentFields,
  isAgentHookInstallAllowed,
  isAgentHookInstallEnabled,
  isLocalAgentStatusHooksEnabled,
  parseAgentHookConsent,
  parseAgentHookRoute,
  readAgentHookExclusions,
  replaceAgentHookExclusion,
  type AgentHookConsentGlobalSettings,
  type AgentHookConsentTarget
} from './agent-hook-consent'
import {
  agentHookConsentAnswerRequestSchema,
  agentHookConsentOfferRequestSchema,
  agentHookConsentReadRequestSchema,
  agentHookConsentRendererAnswerRequestSchema,
  isActionAllowedForConsentSurface
} from './agent-hook-consent-contract'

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
    const settings = { ...answer, agentHookAdmission: admission }
    expect(isAgentHookInstallAllowed(settings, 'claude', true)).toBe(true)
    expect(isLocalAgentStatusHooksEnabled(settings, true)).toBe(true)
    expect(
      isLocalAgentStatusHooksEnabled({ ...settings, agentStatusHooksEnabled: false }, true)
    ).toBe(false)
  }
})

it('ignores every answer and birth record while consent is off', () => {
  for (const answer of answers) {
    const settings = { ...answer, agentHookAdmission: born }
    expect(isAgentHookInstallAllowed(settings, 'claude')).toBe(true)
    expect(isLocalAgentStatusHooksEnabled(settings)).toBe(true)
  }
})

it('allows treatment installs only when master is all and not declined, with no isolated grants', () => {
  const allowed = (answer: AgentHookConsentGlobalSettings, agent = 'claude') =>
    isAgentHookInstallAllowed({ ...answer, agentHookAdmission: born }, agent, true)
  const localOn = (
    answer: AgentHookConsentGlobalSettings & { agentStatusHooksEnabled?: boolean }
  ) => isLocalAgentStatusHooksEnabled({ ...answer, agentHookAdmission: born }, true)

  expect(allowed({})).toBe(false)
  expect(localOn({})).toBe(false)
  expect(allowed({}, 'gemini')).toBe(false)
  expect(allowed({ agentHookPrompt: 'never' })).toBe(false)
  expect(localOn({ agentHookPrompt: 'never' })).toBe(false)
  expect(allowed({ agentHookConsent: { claude: 'declined' } })).toBe(false)
  // Isolated grant-only entries never authorize installs under the binary model.
  expect(allowed({ agentHookConsent: { claude: 'granted' } })).toBe(false)
  expect(allowed({ agentHookPrompt: 'never', agentHookConsent: { claude: 'granted' } })).toBe(false)
  expect(localOn({ agentHookConsent: { claude: 'granted' } })).toBe(false)
  // Master 'all' authorizes every non-declined roster member independently of raw agentStatusHooksEnabled.
  expect(localOn({ agentHookPrompt: 'all', agentStatusHooksEnabled: false })).toBe(true)
  expect(allowed({ agentHookPrompt: 'all' }, 'codex')).toBe(true)
  expect(allowed({ agentHookPrompt: 'all' }, 'gemini')).toBe(true)
  expect(allowed({ agentHookPrompt: 'all', agentHookConsent: { claude: 'declined' } })).toBe(false)
  expect(
    isAgentHookInstallEnabled(
      {
        agentHookAdmission: born,
        agentHookPrompt: 'all',
        agentStatusHooksEnabled: false,
        disabledTuiAgents: ['gemini'],
        agentHookConsent: { claude: 'declined' }
      },
      'codex',
      true
    )
  ).toBe(true)
  expect(
    isAgentHookInstallEnabled(
      {
        agentHookAdmission: born,
        agentHookPrompt: 'all',
        disabledTuiAgents: ['gemini']
      },
      'gemini',
      true
    )
  ).toBe(false)
  expect(
    isAgentHookInstallEnabled(
      {
        agentHookAdmission: born,
        agentHookPrompt: 'all',
        agentHookConsent: { claude: 'declined' }
      },
      'claude',
      true
    )
  ).toBe(false)
  // Agents that write only into Orca-owned folders stay allowed at the consent predicate.
  expect(allowed({}, 'mimo-code')).toBe(true)
  expect(allowed({}, 'unknown-agent')).toBe(true)
})

it('fails closed when protected consent fields are malformed', () => {
  const cases = [
    { agentHookAdmission: born, agentHookPrompt: 'yes' },
    { agentHookAdmission: born, agentHookPrompt: 'all', agentHookConsent: ['declined'] },
    { agentHookAdmission: born, agentHookPrompt: 'all', agentHookConsent: { claude: 'maybe' } },
    { agentHookAdmission: born, agentHookPrompt: 'all', agentHookConsent: { unknown: 'declined' } }
  ]
  for (const malformed of cases) {
    expect(hasValidAgentHookConsentFields(malformed)).toBe(false)
    expect(isLocalAgentStatusHooksEnabled(malformed, true)).toBe(false)
    expect(isAgentHookInstallAllowed(malformed, 'claude', true)).toBe(false)
    expect(isAgentHookInstallAllowed(malformed, 'codex', true)).toBe(false)
  }
})

it('applies master all, never, and sparse exclusions separately across the five plugin agents', () => {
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
    expect(allowed({ agentHookConsent: { [agent]: 'granted' } }, agent)).toBe(false)
    expect(allowed({ agentHookPrompt: 'all' }, agent)).toBe(true)
    expect(
      allowed({ agentHookPrompt: 'all', agentHookConsent: { [agent]: 'declined' } }, agent)
    ).toBe(false)
  }
  expect(
    allowed({ agentHookPrompt: 'all', agentHookConsent: { opencode: 'declined' } }, 'opencode2')
  ).toBe(true)
  expect(
    allowed({ agentHookPrompt: 'all', agentHookConsent: { opencode2: 'declined' } }, 'opencode')
  ).toBe(true)
})

it('replaces the exclusion map instead of merging stale entries', () => {
  const before = { claude: 'declined' as const, codex: 'granted' as const }
  expect(agentHookMasterOnPatch()).toEqual({ agentHookPrompt: 'all', agentHookConsent: {} })
  expect(replaceAgentHookExclusion(before, 'gemini', true)).toEqual({
    claude: 'declined',
    gemini: 'declined'
  })
  expect(
    replaceAgentHookExclusion({ claude: 'declined', gemini: 'declined' }, 'claude', false)
  ).toEqual({ gemini: 'declined' })
  expect(readAgentHookExclusions({ agentHookConsent: before })).toEqual(['claude'])

  // Ruling 10, 11 & 18: step 1 declines all targets while keeping 'all'; step 3 settles 'never' only when every pending agent is verified removed (or the pending roster is verifiably empty).
  const pendingOff = agentHookMasterOffPendingPatch()
  expect(pendingOff.agentHookPrompt).toBe('all')
  expect(Object.keys(pendingOff.agentHookConsent ?? {}).sort()).toEqual(
    [...AGENT_HOOK_CONSENT_TARGETS].sort()
  )
  for (const agent of AGENT_HOOK_CONSENT_TARGETS) {
    expect(
      isAgentHookInstallAllowed({ agentHookAdmission: born, ...pendingOff }, agent, true)
    ).toBe(false)
  }

  // Empty aggregate against a non-empty pending map never settles off.
  expect(
    agentHookMasterOffPatchFromResults(pendingOff.agentHookConsent, {
      pendingAgents: [],
      removedAgents: [],
      failedAgents: []
    })
  ).toEqual({ agentHookPrompt: 'all', agentHookConsent: {} })
  // Partial coverage against the full pending roster leaves missing agents unresolved.
  expect(
    agentHookMasterOffPatchFromResults(pendingOff.agentHookConsent, {
      pendingAgents: ['cursor', 'claude'],
      removedAgents: ['cursor', 'claude'],
      failedAgents: []
    })
  ).toEqual({
    agentHookPrompt: 'all',
    agentHookConsent: { cursor: 'declined', claude: 'declined' }
  })
  // Missing agent in an explicit pending roster stays unresolved.
  expect(
    agentHookMasterOffPatchFromResults(undefined, {
      pendingAgents: ['cursor', 'kimi'],
      removedAgents: ['cursor'],
      failedAgents: []
    })
  ).toEqual({ agentHookPrompt: 'all', agentHookConsent: { cursor: 'declined' } })
  // Full coverage across the pending roster settles off.
  expect(
    agentHookMasterOffPatchFromResults(pendingOff.agentHookConsent, {
      pendingAgents: AGENT_HOOK_CONSENT_TARGETS,
      removedAgents: AGENT_HOOK_CONSENT_TARGETS,
      failedAgents: []
    })
  ).toEqual({ agentHookPrompt: 'never', agentHookConsent: {} })
  // Verifiably empty pending roster settles off.
  expect(
    agentHookMasterOffPatchFromResults(undefined, {
      pendingAgents: [],
      removedAgents: [],
      failedAgents: []
    })
  ).toEqual({ agentHookPrompt: 'never', agentHookConsent: {} })
  expect(
    agentHookMasterOffPatchFromResults(
      {},
      { pendingAgents: [], removedAgents: [], failedAgents: [] }
    )
  ).toEqual({ agentHookPrompt: 'never', agentHookConsent: {} })

  const partialOff = agentHookMasterOffPatchFromResults(
    { gemini: 'declined', claude: 'declined', codex: 'granted' },
    {
      pendingAgents: ['gemini', 'cursor', 'claude'],
      removedAgents: ['gemini', 'cursor', 'claude'],
      failedAgents: ['claude']
    }
  )
  expect(partialOff).toEqual({
    agentHookPrompt: 'all',
    agentHookConsent: { gemini: 'declined', cursor: 'declined' }
  })
  const retainedSharedOff = agentHookMasterOffPatchFromResults(undefined, {
    pendingAgents: ['kimi', 'cursor'],
    removedAgents: ['kimi'],
    failedAgents: [],
    retainedSharedAgents: ['cursor']
  })
  expect(retainedSharedOff).toEqual({
    agentHookPrompt: 'all',
    agentHookConsent: { kimi: 'declined' }
  })
  const partialSettings = { agentHookAdmission: born, ...partialOff }
  expect(isLocalAgentStatusHooksEnabled(partialSettings, true)).toBe(true)
  expect(isAgentHookInstallAllowed(partialSettings, 'cursor', true)).toBe(false)
  expect(isAgentHookInstallAllowed(partialSettings, 'gemini', true)).toBe(false)
  expect(isAgentHookInstallAllowed(partialSettings, 'claude', true)).toBe(true)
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
  expect(parseAgentHookConsent(['declined'])).toEqual({})
})

it("never applies this computer's new-profile record to a WSL guest, SSH host or paired host", () => {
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
  // A declined treatment profile keeps raw agentStatusHooksEnabled true so guests keep installing.
  const localRefused = {
    agentHookAdmission: born,
    agentHookPrompt: 'never' as const,
    agentStatusHooksEnabled: true
  }
  const forGuest = agentHookSettingsForOtherHost(localRefused, true)
  expectTypeOf(forGuest.agentHookAdmission).toEqualTypeOf<typeof born | undefined>()
  expect(isLocalAgentStatusHooksEnabled(localRefused, true)).toBe(false)
  expect(isLocalAgentStatusHooksEnabled(forGuest, true)).toBe(true)
  expect(isAgentHookInstallAllowed(forGuest, 'claude', true)).toBe(true)
  expect(isAgentHookInstallAllowed(localRefused, 'claude', true)).toBe(false)
})

it('enforces strict binary read, offer, and answer contract invariants', () => {
  const cardCtx = { surface: 'desktop_card' as const, launchSource: 'desktop' as const }
  const settingsCtx = { surface: 'settings' as const, launchSource: 'desktop' as const }
  const cliCtx = { surface: 'cli_non_interactive' as const, launchSource: 'cli' as const }

  expect(agentHookConsentReadRequestSchema.safeParse({}).success).toBe(true)
  expect(agentHookConsentReadRequestSchema.safeParse({ includeStatus: true }).success).toBe(true)
  expect(agentHookConsentReadRequestSchema.safeParse({ extra: 1 }).success).toBe(false)

  expect(agentHookConsentOfferRequestSchema.safeParse({}).success).toBe(true)
  expect(
    agentHookConsentOfferRequestSchema.safeParse({ observedAgent: 'claude', context: cardCtx })
      .success
  ).toBe(true)
  expect(
    agentHookConsentOfferRequestSchema.safeParse({ observedAgent: 'claude', agents: ['claude'] })
      .success
  ).toBe(false)

  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'accept',
      revision: 'rev-1',
      context: cardCtx
    }).success
  ).toBe(true)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'accept',
      agent: 'claude',
      revision: 'rev-1',
      context: cardCtx
    }).success
  ).toBe(false)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'accept',
      revision: 'rev-1',
      context: settingsCtx
    }).success
  ).toBe(false)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'set_master',
      enabled: true,
      revision: 'rev-1',
      context: settingsCtx
    }).success
  ).toBe(true)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'set_master',
      enabled: true,
      revision: 'rev-1',
      context: cliCtx
    }).success
  ).toBe(false)
  expect(
    agentHookConsentAnswerRequestSchema.safeParse({
      action: 'set_master',
      enabled: false,
      revision: 'rev-1',
      context: cliCtx
    }).success
  ).toBe(true)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'set_agent',
      agent: 'opencode2',
      enabled: false,
      revision: 'rev-1',
      context: settingsCtx
    }).success
  ).toBe(true)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'set_agent',
      enabled: false,
      revision: 'rev-1',
      context: settingsCtx
    }).success
  ).toBe(false)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'retry',
      revision: 'rev-1',
      context: cardCtx
    }).success
  ).toBe(true)
  expect(
    agentHookConsentRendererAnswerRequestSchema.safeParse({
      action: 'retry',
      agent: 'claude',
      revision: 'rev-1',
      context: settingsCtx
    }).success
  ).toBe(true)

  expect(isActionAllowedForConsentSurface('accept', 'desktop_card')).toBe(true)
  expect(isActionAllowedForConsentSurface('accept', 'settings')).toBe(false)
  expect(isActionAllowedForConsentSurface('set_agent', 'settings')).toBe(true)
  expect(isActionAllowedForConsentSurface('set_agent', 'desktop_card')).toBe(false)
  expect(isActionAllowedForConsentSurface('set_master', 'cli_non_interactive')).toBe(true)
})
