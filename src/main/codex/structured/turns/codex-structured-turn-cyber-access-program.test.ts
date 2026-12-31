// Codex exposes per-model Daybreak availability via model/list and rejects Daybreak turns on unsupported models (#83970).
import { expect, it } from 'vitest'
import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  codexRunningTurnOptions,
  compileCodexMessageOptions,
  structuredMessageSteeringOptionsDiffer
} from '#shared/agent-session/options/codex-message-compiler'
import { savedEffectiveCyberAccessProgram } from '#shared/agent-session/options/reconciliation/structured-agent-session-effective-cyber-access-program'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { startCodexTurn } from './codex-structured-turn-start'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

async function codexHost(
  rows: readonly Record<string, unknown>[],
  saved: Record<string, string>,
  nativeDefaults?: { daybreak?: boolean }
) {
  const store = new AgentModelCatalogStore()
  const { models } = await listCodexModelPages(async () => ({
    data: rows,
    nextCursor: null
  }))
  store.recordSuccess('account', 'codex', { models, origin: 'probe', complete: true }, 'discovery')
  const sent: { method: string; params?: Record<string, unknown> }[] = []
  const request: CodexTurnHost['connection']['request'] = async (method, params) => {
    sent.push({ method, params })
    return { turn: { id: 'turn' } }
  }
  const host = {
    threadId: 'thread',
    options: new Map(Object.entries(saved)),
    reportedOptions: { model: saved.model },
    appliedTurnOptions: { model: saved.model },
    appliedTurnInputOptions: { ...saved },
    ...(nativeDefaults ? { nativeDefaults } : {}),
    catalogAccess: { store, fingerprint: 'account', accountHomePath: '/codex' },
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: { request }
  } satisfies CodexTurnHost
  return { host, sent, models }
}

const DAYBREAK_MODEL = {
  model: 'gpt-6-sol',
  availableAccessPrograms: {
    cyber: ['standard', 'daybreakBlue', 'daybreakRed'],
    daybreakAvailability: 'available'
  }
}

const STANDARD_ONLY_MODEL = {
  model: 'gpt-6.3-astra',
  availableAccessPrograms: {
    cyber: ['standard'],
    daybreakAvailability: 'unavailableForModel'
  }
}

const ENROLLMENT_REQUIRED_MODEL = {
  model: 'gpt-6-luna',
  availableAccessPrograms: {
    cyber: ['standard', 'daybreakBlue'],
    daybreakAvailability: 'enrollmentRequired'
  }
}

const LEGACY_MODEL = {
  model: 'gpt-5.6-sol'
}

it('parses availableAccessPrograms from model/list and hides unavailable or un-enrolled models', async () => {
  const { models } = await codexHost(
    [DAYBREAK_MODEL, STANDARD_ONLY_MODEL, ENROLLMENT_REQUIRED_MODEL, LEGACY_MODEL],
    { model: 'gpt-6-sol' }
  )

  expect(models.find((m) => m.id === 'gpt-6-sol')?.cyberAccessPrograms).toEqual([
    { value: 'daybreakBlue', label: 'Daybreak Blue' },
    { value: 'daybreakRed', label: 'Daybreak Red' }
  ])
  expect(models.find((m) => m.id === 'gpt-6.3-astra')?.cyberAccessPrograms).toEqual([])
  expect(models.find((m) => m.id === 'gpt-6-luna')?.cyberAccessPrograms).toEqual([])
  expect(models.find((m) => m.id === 'gpt-5.6-sol')?.cyberAccessPrograms).toBeUndefined()
})

it('sends an authorized cyberAccessProgram on turn/start and falls back to standard on unsupported models', async () => {
  const rows = [DAYBREAK_MODEL, STANDARD_ONLY_MODEL]
  const authorized = { model: 'gpt-6-sol', cyberAccessProgram: 'daybreakBlue' as const }
  const { host: h1, sent: s1 } = await codexHost(rows, authorized)
  await startCodexTurn(h1, {
    clientMessageId: 'm1',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'audit' }] },
    executionOptions: authorized,
    turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(h1), authorized)
  })
  expect(s1[0]?.params?.cyberAccessProgram).toBe('daybreakBlue')

  const switched = { model: 'gpt-6.3-astra', cyberAccessProgram: 'daybreakBlue' as const }
  const { host: h2, sent: s2 } = await codexHost(rows, switched)
  await startCodexTurn(h2, {
    clientMessageId: 'm2',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'code' }] },
    executionOptions: switched,
    turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(h2), switched)
  })
  expect(s2[0]?.params?.cyberAccessProgram).toBe('standard')
  expect(Object.fromEntries(h2.options)).toEqual(switched)
  expect(h2.appliedTurnInputOptions?.cyberAccessProgram).toBe('standard')
  const switchedSteering = {
    kind: 'codex',
    compiler: captureCodexMessageCompilerInputs(h2)
  } as const
  expect(
    structuredMessageSteeringOptionsDiffer(switchedSteering, {
      model: 'gpt-6.3-astra',
      cyberAccessProgram: 'standard'
    })
  ).toBe(false)
  expect(structuredMessageSteeringOptionsDiffer(switchedSteering, switched)).toBe(false)
  expect(structuredMessageSteeringOptionsDiffer(switchedSteering, undefined)).toBe(false)
  expect(
    codexRunningTurnOptions(switchedSteering, {
      model: 'gpt-6.3-astra',
      cyberAccessProgram: 'standard'
    })
  ).toMatchObject({ cyberAccessProgram: 'standard' })
})

it('forces standard on unsupported models when config.toml enables daybreak globally, and omits otherwise', async () => {
  const rows = [DAYBREAK_MODEL, STANDARD_ONLY_MODEL, LEGACY_MODEL]

  const { host: hConfigured, sent: sConfigured } = await codexHost(
    rows,
    { model: 'gpt-6.3-astra' },
    { daybreak: true }
  )
  await startCodexTurn(hConfigured, {
    clientMessageId: 'm3',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
    executionOptions: { model: 'gpt-6.3-astra' },
    turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(hConfigured), {
      model: 'gpt-6.3-astra'
    })
  })
  expect(sConfigured[0]?.params?.cyberAccessProgram).toBe('standard')

  const { host: hDefault, sent: sDefault } = await codexHost(rows, { model: 'gpt-6.3-astra' })
  await startCodexTurn(hDefault, {
    clientMessageId: 'm4',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
    executionOptions: { model: 'gpt-6.3-astra' },
    turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(hDefault), {
      model: 'gpt-6.3-astra'
    })
  })
  expect(sDefault[0]?.params?.cyberAccessProgram).toBeUndefined()

  const { host: hLegacy, sent: sLegacy } = await codexHost(
    rows,
    { model: 'gpt-5.6-sol' },
    { daybreak: true }
  )
  await startCodexTurn(hLegacy, {
    clientMessageId: 'm5',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] },
    executionOptions: { model: 'gpt-5.6-sol' },
    turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(hLegacy), {
      model: 'gpt-5.6-sol'
    })
  })
  expect(sLegacy[0]?.params?.cyberAccessProgram).toBeUndefined()
})

it('flags the first mid-turn cyberAccessProgram pick as a settings change and reconciles resting default models', async () => {
  const { host, models } = await codexHost([DAYBREAK_MODEL, STANDARD_ONLY_MODEL], {
    model: 'gpt-6-sol'
  })
  const steering = { kind: 'codex', compiler: captureCodexMessageCompilerInputs(host) } as const
  expect(structuredMessageSteeringOptionsDiffer(steering, { model: 'gpt-6-sol' })).toBe(false)
  expect(
    structuredMessageSteeringOptionsDiffer(steering, {
      model: 'gpt-6-sol',
      cyberAccessProgram: 'daybreakBlue'
    })
  ).toBe(true)
  expect(
    codexRunningTurnOptions(steering, { model: 'gpt-6-sol', cyberAccessProgram: 'daybreakBlue' })
  ).toBeNull()

  const { host: hBlue } = await codexHost([DAYBREAK_MODEL, STANDARD_ONLY_MODEL], {
    model: 'gpt-6-sol',
    cyberAccessProgram: 'daybreakBlue'
  })
  const blueSteering = {
    kind: 'codex',
    compiler: captureCodexMessageCompilerInputs(hBlue)
  } as const
  expect(
    codexRunningTurnOptions(blueSteering, { model: 'gpt-6-sol', cyberAccessProgram: 'standard' })
  ).toBeNull()
  expect(
    codexRunningTurnOptions(blueSteering, {
      model: 'gpt-6-sol',
      cyberAccessProgram: 'daybreakBlue'
    })
  ).toMatchObject({ cyberAccessProgram: 'daybreakBlue' })

  expect(
    savedEffectiveCyberAccessProgram(
      { cyberAccessProgram: 'daybreakBlue', model: 'gpt-6.3-astra' },
      models
    )
  ).toBe('standard')
  expect(
    savedEffectiveCyberAccessProgram(
      { cyberAccessProgram: 'daybreakBlue', model: 'gpt-6-sol' },
      models
    )
  ).toBe('daybreakBlue')
})
