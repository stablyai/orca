// What automation.create and automation.update save when a turn for someone who may only ask sends them.
import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type * as BotReadFor from '../../../../bots/turns/bot-read-for'
import { LOOK_AROUND_REFUSAL } from '../../../../bots/bot-look-around-policy'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { noClientBrowserPages } from '../../testing/no-client-browser-pages.test-fixtures'
import type { RpcContext } from '../../core'
import { editedFor, withWhomItIsFor } from './runs-in-caller-chat'
import { AUTOMATION_METHODS } from './automations'

const DANA = {
  kind: 'person' as const,
  source: 'slack' as const,
  userId: 'U_DANA',
  workspaceId: 'T1',
  role: 'member'
} as const
const whomCallerWorksFor = vi.hoisted(() => vi.fn())
vi.mock('../../../../bots/turns/bot-read-for', async (original) => ({
  ...(await original<typeof BotReadFor>()),
  whomCallerWorksFor
}))
vi.mock('./automation-trigger-omissions', () => ({
  triggerOmissions: async () => ({}),
  hearingNotes: async () => ({}),
  firedWaits: () => []
}))
vi.mock('../../../automation-saved-card', () => ({ recordAutomationSavedCard: () => {} }))

const CHAT = '55555555-5555-4555-8555-555555555555'
const bot: AutomationBotTarget = { botId: 'ranger', runsIn: 'new', resultsTo: 'none' }
const saved = { id: 'auto-1', name: 'Digest', prompt: 'Read the guide', bot }

afterEach(() => {
  vi.resetAllMocks()
})

function makeAutomationRpcRuntime(
  create: ReturnType<typeof vi.fn>,
  update: ReturnType<typeof vi.fn>,
  remove: ReturnType<typeof vi.fn>
): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: saving one from a chat of no listed bot reads only these fields.
  return {
    parts: {
      bots: {
        records: {
          list: () => [],
          get: () => null,
          enabled: () => true,
          shareRoles: { readable: () => true, teamOf: () => undefined }
        },
        lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
        inAutomationLane: (_id: string, operation: () => Promise<unknown>) => operation()
      },
      browser: noClientBrowserPages,
      host: { getRuntimeId: () => 'test-runtime' },
      commands: {
        automations: {
          create,
          update,
          show: () => saved,
          ownerPrecondition: () => null,
          delete: remove
        }
      }
    }
  } as unknown as OrcaRuntimeService
}

it.each([
  ['theirs', DANA, { isFor: DANA }],
  ['the owner’s', { kind: 'owner' }, {}]
])('saves one as %s', async (_, whom, kept) => {
  whomCallerWorksFor.mockResolvedValue(whom)
  const create = vi.fn(async (input: object) => ({ ...saved, ...input }))
  const remove = vi.fn(async (id: string) => ({ removed: true, id }))
  const update = vi.fn(async (_id: string, updates: object) => ({ ...saved, ...updates }))
  const runtime = makeAutomationRpcRuntime(create, update, remove)
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  const call = async (method: string, params: object) =>
    await dispatcher.dispatch(
      { id: 'r', authToken: 't', method, params: { ...params, callerSessionId: CHAT } },
      { caller: { kind: 'local-cli' } }
    )
  const made = await call('automation.create', {
    name: 'Digest',
    prompt: 'Read the guide',
    agentId: 'claude',
    workspaceMode: 'existing',
    rrule: 'FREQ=DAILY',
    dtstart: 1,
    bot: { ...bot, isFor: { kind: 'owner' } }
  })
  expect(made).toMatchObject({ ok: true })
  // Never whom the call itself names.
  expect(create.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ bot: { ...bot, ...kept } }))
  const [, asking, , judgedBy] = whomCallerWorksFor.mock.calls[0]!
  expect([asking, judgedBy]).toEqual([CHAT, 'ranger'])
  const edited = await call('automation.update', { id: 'auto-1', updates: { prompt: 'The map' } })
  expect(edited).toMatchObject(
    'isFor' in kept
      ? { ok: false, error: { message: expect.stringContaining('full access, can change') } }
      : { ok: true }
  )
  expect(update).toHaveBeenCalledTimes('isFor' in kept ? 0 : 1)
  const deleted = await dispatcher.dispatch(
    {
      id: 'r',
      authToken: 't',
      method: 'automation.delete',
      params: { id: 'auto-1' },
      orchestrationCompatibilityEvidence: { agentSessionId: CHAT }
    },
    { caller: { kind: 'local-cli' } }
  )
  expect(whomCallerWorksFor.mock.lastCall?.[1]).toBe(CHAT)
  expect(deleted).toMatchObject(
    'isFor' in kept
      ? { error: { message: expect.stringMatching(/full access, can delete this automation\.$/) } }
      : { ok: true }
  )
  expect(remove).toHaveBeenCalledTimes('isFor' in kept ? 0 : 1)
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only that a plugin called is read.
const PLUGIN = { key: 'p', name: 'P' } as unknown as RpcContext['plugin']

it.each<[string, Partial<RpcContext>, boolean]>([
  ['their own window', { caller: { kind: 'desktop' } }, true],
  ['their own device', { caller: { kind: 'paired-device', deviceId: 'own' } }, true],
  ['any device paired in full', { caller: { kind: 'paired-device', deviceId: 'other' } }, true],
  ['their shell outside Orca', { caller: { kind: 'local-cli' } }, true],
  [
    'the terminal an agent runs in',
    { caller: { kind: 'local-cli' }, orchestrationCompatibilityEvidence: { terminalHandle: 't' } },
    false
  ],
  [
    'a chat that couldn’t be named',
    { caller: { kind: 'local-cli' }, orchestrationCompatibilityEvidence: { agentSessionId: CHAT } },
    false
  ],
  [
    'an agent’s CLI over their device',
    { caller: { kind: 'paired-device', deviceId: 'own', agent: true } },
    false
  ],
  ['a plugin', { caller: { kind: 'desktop' }, plugin: PLUGIN }, false],
  ['nobody Orca knows', {}, false]
])('takes new instructions from %s as the owner’s only when they are', async (_, from, owners) => {
  whomCallerWorksFor.mockResolvedValue(undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an edit from no chat reads only who sent it.
  const context = {
    ...from,
    runtime: {
      parts: {
        records: { teammateOfTerminalHandle: () => null },
        agents: { isTerminalRunningAgent: async () => true },
        orchestration: {
          getOrchestrationDb: () => ({
            dispatchLookup: { getActiveDispatchForTerminal: () => undefined }
          })
        }
      }
    }
  } as unknown as RpcContext
  const danas = { prompt: 'Read the guide', bot: { ...bot, isFor: DANA } }
  expect(await editedFor(context, undefined, danas, { prompt: 'Read the map' })).toEqual(
    owners ? { bot: { ...bot, isFor: { kind: 'owner' } } } : {}
  )
})

it.each<[string, Partial<RpcContext>, boolean]>([
  ['the owner’s window', { caller: { kind: 'desktop' } }, false],
  ['a phone', { caller: { kind: 'paired-device', deviceId: 'd' }, pairedDeviceId: 'd' }, false],
  [
    'the CLI on a paired computer',
    { caller: { kind: 'paired-device', deviceId: 'd', agent: true }, pairedDeviceId: 'd' },
    false
  ],
  ['a turn', { caller: { kind: 'local-cli' } }, true]
])('refuses a save when no turn can be read only from a turn: %s', async (_, from, refused) => {
  whomCallerWorksFor.mockRejectedValue(new Error('no journal'))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a save reads only who sent it, and the chat it names.
  const context = { ...from, runtime: { parts: { bots: {}, host: {} } } } as unknown as RpcContext
  const save = Promise.all([
    withWhomItIsFor(context, CHAT, bot),
    editedFor(context, CHAT, { bot, prompt: 'Read the guide' }, { prompt: 'Read the map' })
  ])
  await (refused
    ? expect(save).rejects.toThrow('changed nothing')
    : expect(save).resolves.toEqual([bot, {}]))
})

it('believes the chat Orca verified over the one a call names', async () => {
  whomCallerWorksFor.mockResolvedValue({ kind: 'owner' })
  const verified = '66666666-6666-4666-8666-666666666666'
  const lookAround = { botOfLook: (id: string) => (id === verified ? 'ranger' : null) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a call from a Look around run is refused before anything else is read.
  const context = {
    runtime: { parts: { bots: { lookAround } } },
    orchestrationCaller: { sessionId: verified }
  } as unknown as RpcContext
  for (const name of ['automation.create', 'automation.update']) {
    const method = AUTOMATION_METHODS.find((one) => one.name === name)!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above, only the claimed chat is read.
    const params = { id: 'auto-1', updates: {}, callerSessionId: CHAT } as never
    await expect(method.handler(params, context)).rejects.toThrow(LOOK_AROUND_REFUSAL)
  }
})

it('marks ownerAuthorizedPermission only for direct owner desktop/paired-device callers, never bot-scoped CLI or plugins', async () => {
  whomCallerWorksFor.mockResolvedValue({ kind: 'owner' })
  const create = vi.fn(async (input: object) => ({ ...saved, ...input }))
  const update = vi.fn(async (_id: string, updates: object) => ({ ...saved, ...updates }))
  const runtime = makeAutomationRpcRuntime(create, update, vi.fn())
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  const baseCreate = {
    name: 'Check',
    prompt: 'Run check',
    agentId: 'claude',
    workspaceMode: 'existing',
    rrule: 'FREQ=DAILY',
    dtstart: 1,
    bot,
    launchSetupPatch: { choices: { permissionMode: 'full-access' } }
  }

  // Bot-scoped local CLI caller: never owner-authorized.
  await dispatcher.dispatch(
    {
      id: 'r1',
      authToken: 't',
      method: 'automation.create',
      params: { ...baseCreate, callerSessionId: CHAT }
    },
    { caller: { kind: 'local-cli' } }
  )
  expect(create.mock.lastCall?.[0]).not.toHaveProperty('ownerAuthorizedPermission')

  // Desktop owner window without callerSessionId: owner-authorized.
  await dispatcher.dispatch(
    { id: 'r2', authToken: 't', method: 'automation.create', params: baseCreate },
    { caller: { kind: 'desktop' } }
  )
  expect(create.mock.lastCall?.[0]).toEqual(
    expect.objectContaining({ ownerAuthorizedPermission: true })
  )

  // Bot-scoped update vs desktop owner update.
  await dispatcher.dispatch(
    {
      id: 'r3',
      authToken: 't',
      method: 'automation.update',
      params: {
        id: 'auto-1',
        callerSessionId: CHAT,
        updates: { launchSetupPatch: { choices: { permissionMode: 'full-access' } } }
      }
    },
    { caller: { kind: 'local-cli' } }
  )
  expect(update.mock.lastCall?.[1]).not.toHaveProperty('ownerAuthorizedPermission')

  await dispatcher.dispatch(
    {
      id: 'r4',
      authToken: 't',
      method: 'automation.update',
      params: {
        id: 'auto-1',
        updates: { launchSetupPatch: { choices: { permissionMode: 'full-access' } } }
      }
    },
    { caller: { kind: 'desktop' } }
  )
  expect(update.mock.lastCall?.[1]).toEqual(
    expect.objectContaining({ ownerAuthorizedPermission: true })
  )
})
