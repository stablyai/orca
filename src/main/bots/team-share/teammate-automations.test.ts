// Which automations a teammate's own app lists, opens and changes: the ones they made on the shared bot.
import { expect, it, vi } from 'vitest'
import type { Automation, AutomationBotTarget } from '#shared/automations/automation-definition'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { noClientBrowserPages } from '../../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import { makeTestBot } from '../core/bot.test-fixture'

const LEA = 'acct-lea'
const leaInSlack: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U_LEA',
  workspaceId: 'T1',
  viaAccount: LEA,
  role: 'member'
}
const automation = (id: string, bot?: Partial<AutomationBotTarget>): Automation =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: listing and editing read only these fields.
  ({
    id,
    name: id,
    prompt: 'Read the guide',
    enabled: true,
    ...(bot ? { bot: { botId: 'scout', runsIn: 'new', resultsTo: 'none', ...bot } } : {})
  }) as unknown as Automation
const SAVED = [
  automation('leas', { home: LEA }),
  automation('leas-from-slack', { isFor: leaInSlack }),
  automation('sams', { home: 'acct-sam' }),
  automation('owners', {}),
  automation('leas-on-another-bot', { botId: 'ranger', home: LEA }),
  automation('owners-project')
]

function host(member: boolean) {
  const update = vi.fn(async (id: string, updates: object) => ({ ...automation(id), ...updates }))
  const bot = makeTestBot({ id: 'scout', folderWorkspaceId: 'home' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a teammate's automation calls read only these parts.
  const runtime = {
    parts: {
      bots: {
        records: {
          list: () => [bot],
          enabled: () => true,
          shareRoles: {
            accessOf: () => (member ? 'member' : 'full'),
            roleOf: () => undefined,
            adminNames: () => []
          }
        },
        lookAround: { botOfLook: () => null }
      },
      browser: noClientBrowserPages,
      host: { getRuntimeId: () => 'test-runtime' },
      commands: {
        automations: {
          list: () => SAVED,
          listForScope: () => ({
            automations: SAVED,
            items: SAVED.map(({ id }) => ({ automationId: id, selector: { kind: 'self' } })),
            orphanCount: 3
          }),
          listRunsByAutomation: () => new Map(),
          show: (id: string) => {
            const found = SAVED.find((entry) => entry.id === id)
            if (!found) {
              throw new Error('Automation not found.')
            }
            return found
          },
          ownerPrecondition: () => null,
          update
        }
      }
    }
  } as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  const callerScope: BotShareCallerScope = {
    kind: 'bot-share',
    botId: 'scout',
    accountId: LEA,
    workspaceTier: true,
    ...(member ? { member: true as const } : {})
  }
  const call = async (method: string, params: object = {}) =>
    await dispatcher.dispatch(
      { id: 'r', authToken: 't', method, params },
      { callerScope, caller: { kind: 'paired-device', deviceId: 'leas' }, pairedDeviceId: 'leas' }
    )
  return { call, update }
}

vi.mock('../../runtime/automation-saved-card', () => ({ recordAutomationSavedCard: () => {} }))
vi.mock('../../persistence/moving-wsl-projects/quiescence/wsl-move-host-held-automations', () => ({
  withoutWslMoveHostHeldAutomations: (listed: unknown) => listed,
  assertWslMoveAutomationRunsHere: () => {}
}))

it.each([
  ['a Member', true],
  ['somebody with full access', false]
])('lists and opens for %s only what they made on the shared bot', async (_, member) => {
  const { call, update } = host(member)
  const listed = await call('automation.list')
  expect(listed).toMatchObject({
    ok: true,
    result: {
      automations: [{ id: 'leas' }, { id: 'leas-from-slack' }],
      items: [{ automationId: 'leas' }, { automationId: 'leas-from-slack' }],
      orphanCount: 0
    }
  })
  expect(await call('automation.show', { id: 'leas' })).toMatchObject({ ok: true })
  expect(await call('automation.show', { id: 'deleted' })).toMatchObject({
    error: { message: 'Automation not found.' }
  })
  const edit = { updates: { prompt: 'The map' } }
  for (const id of ['sams', 'owners', 'leas-on-another-bot', 'owners-project']) {
    const refused = { ok: false, error: { message: 'automation_not_found' } }
    expect(await call('automation.show', { id })).toMatchObject(refused)
    expect(await call('automation.update', { id, ...edit })).toMatchObject(refused)
    expect(await call('automation.delete', { id })).toMatchObject(refused)
    expect(await call('automation.runs', { automationId: id })).toMatchObject(refused)
  }
  // Every run on the host.
  expect(await call('automation.runs')).toMatchObject({ ok: false })
  expect(update).not.toHaveBeenCalled()
  expect(await call('automation.update', { id: 'leas', ...edit })).toMatchObject({ ok: true })
  expect(update).toHaveBeenCalledOnce()
})

it('takes from their app what it takes from them in chat: no check command, and no other bot', async () => {
  const precheck = { command: 'ls', timeoutSeconds: 5 }
  const member = host(true)
  expect(
    await member.call('automation.update', { id: 'leas', updates: { precheck } })
  ).toMatchObject({ ok: false, error: { message: expect.stringContaining('check command') } })
  const full = host(false)
  expect(await full.call('automation.update', { id: 'leas', updates: { precheck } })).toMatchObject(
    { ok: true }
  )
  const bot = { botId: 'ranger', runsIn: 'new', resultsTo: 'none' }
  expect(await full.call('automation.update', { id: 'leas', updates: { bot } })).toMatchObject({
    ok: false,
    error: { message: 'automation_not_found' }
  })
  expect(member.update).not.toHaveBeenCalled()
  expect(full.update).toHaveBeenCalledOnce()
})
