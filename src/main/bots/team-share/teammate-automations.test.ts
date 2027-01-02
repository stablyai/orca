// Which automations a teammate's own app lists, opens and changes: the ones they made on the shared bot.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { AGENT_HOME } from '../../automations/automation-launch.test-fixture'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { RuntimeAutomationController } from '../../runtime/integrations/automations/runtime-automation-controller'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { AUTOMATION_METHODS } from '../../runtime/rpc/methods/automations/automations'
import { noClientBrowserPages } from '../../runtime/rpc/testing/no-client-browser-pages.test-fixtures'
import { makeTestBot } from '../core/bot.test-fixture'

const LEA = 'acct-lea'
const leaInSlack = {
  kind: 'person',
  source: 'slack',
  userId: 'U_LEA',
  workspaceId: 'T1',
  viaAccount: LEA,
  role: 'member'
} as const satisfies BotRequestAsker
const leaOnGitHub = { ...leaInSlack, source: 'github', userId: '77', workspaceId: 'acme' } as const
const { viaAccount: _via, ...leaByHand } = { ...leaInSlack, sharedAccount: LEA }
const target = { botId: 'scout', runsIn: 'new', resultsTo: 'none' } as const
const SAVED: Record<string, Partial<AutomationBotTarget> | undefined> = {
  leas: { home: LEA },
  'leas-from-slack': { isFor: leaInSlack },
  'leas-from-github': { isFor: leaOnGitHub },
  'leas-added-by-hand': { isFor: leaByHand },
  sams: { home: 'acct-sam' },
  owners: {},
  'leas-on-another-bot': { botId: 'ranger', home: LEA },
  'owners-project': undefined
}
const theirs = ['leas', 'leas-from-slack']
const theirsOnTeam = ['leas', 'leas-added-by-hand', 'leas-from-github', 'leas-from-slack']

const unused = async () => {
  throw new Error('unexpected lookup')
}

/** The app's calls, against the real store and its writes. */
function host(member: boolean, onTeam = false) {
  const bots = ['scout', 'ranger'].map((id) => makeTestBot({ id, folderWorkspaceId: 'home' }))
  const store = createStore()
  vi.spyOn(store, 'getBots').mockReturnValue(bots)
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([{ ...AGENT_HOME, id: 'home' }])
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  for (const [id, bot] of Object.entries(SAVED)) {
    store.createAutomation(
      {
        name: id,
        prompt: 'Read the guide',
        agentId: 'claude',
        projectId: 'r1',
        workspaceMode: 'existing',
        workspaceId: 'r1::wt1',
        timezone: 'UTC',
        rrule: '0 9 * * *',
        dtstart: 1,
        ...(bot ? { bot: { ...target, ...bot } } : {})
      },
      { id }
    )
  }
  const automations = new RuntimeAutomationController(store, {
    showRepo: unused,
    showManagedWorktree: unused
  })
  const mint = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a save asks only these of the webhooks.
  automations.webhooks.set({
    advertised: () => true,
    signedOut: () => false,
    settle: mint,
    saved: () => {}
  } as unknown as Parameters<typeof automations.webhooks.set>[0])
  let access = member ? 'member' : 'full'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a teammate's automation calls read only these parts.
  const runtime = {
    parts: {
      bots: {
        records: {
          departures: { leaving: () => new Set() },
          list: () => bots,
          enabled: () => true,
          shareRoles: {
            accessOf: () => access,
            roleOf: () => undefined,
            hasMembers: () => onTeam,
            adminNames: () => []
          }
        },
        lookAround: { botOfLook: () => null }
      },
      browser: noClientBrowserPages,
      host: { getRuntimeId: () => 'test-runtime' },
      commands: { automations }
    }
  } as unknown as OrcaRuntimeService
  const dispatcher = new RpcDispatcher({ runtime, methods: AUTOMATION_METHODS })
  const call = async (method: string, params: object = {}) =>
    await dispatcher.dispatch(
      { id: 'r', authToken: 't', method, params },
      {
        callerScope: {
          kind: 'bot-share',
          botId: 'scout',
          accountId: LEA,
          workspaceTier: true,
          ...(access === 'member' ? { member: true as const } : {})
        },
        caller: { kind: 'paired-device', deviceId: 'leas' },
        pairedDeviceId: 'leas'
      }
    )
  const becomes = (now: 'member' | 'full') => (access = now)
  return { store, automations, call, mint, becomes, saved: (id: string) => automations.show(id) }
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-teammate-automations-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))
vi.mock('../../runtime/automation-saved-card', () => ({ recordAutomationSavedCard: () => {} }))
vi.mock('../../persistence/moving-wsl-projects/quiescence/wsl-move-host-held-automations', () => ({
  withoutWslMoveHostHeldAutomations: (listed: unknown) => listed,
  assertWslMoveAutomationRunsHere: () => {}
}))

const listedIds = async ({ call }: ReturnType<typeof host>) => {
  const listed = await call('automation.list')
  return (
    listed.ok &&
    AutomationIds.parse(listed.result)
      .automations.map(({ id }) => id)
      .toSorted()
  )
}
const AutomationIds = z.object({ automations: z.array(z.object({ id: z.string() })) })

it.each([
  ['a Member', true],
  ['somebody with full access', false]
])('lists, opens and changes for %s only what they made on the shared bot', async (_, member) => {
  const app = host(member)
  expect(await listedIds(app)).toEqual(theirs)
  expect(await app.call('automation.show', { id: 'leas' })).toMatchObject({ ok: true })
  // Every run on the host.
  expect(await app.call('automation.runs')).toMatchObject({ ok: false })
  const methods = AUTOMATION_METHODS.filter(
    ({ share }) => share !== 'not-shared' && share.kind === 'automation'
  )
  expect(methods.length).toBeGreaterThan(6)
  for (const { name } of methods) {
    const answers = async (id: string) =>
      await app.call(name, { id, automationId: id, runId: 'run', updates: { prompt: 'The map' } })
    const gone = await answers('deleted')
    expect(gone).toMatchObject({
      ok: false,
      error: { code: 'not_found', message: 'Automation not found.' }
    })
    for (const id of Object.keys(SAVED).filter((one) => !theirs.includes(one))) {
      expect(await answers(id)).toEqual(gone)
      expect(app.saved(id).prompt).toBe('Read the guide')
    }
  }
})

it('finds on a team’s bot what they had made in any app', async () => {
  const app = host(true, true)
  expect(await listedIds(app)).toEqual(theirsOnTeam)
  for (const id of theirsOnTeam) {
    const updates = { prompt: 'Read the map' }
    expect(await app.call('automation.update', { id, updates }), id).toMatchObject({ ok: true })
  }
})

it('keeps whose an automation is when they rewrite it after getting full access', async () => {
  const app = host(true)
  app.becomes('full')
  for (const id of theirs) {
    const updates = { prompt: 'Read the map' }
    expect(await app.call('automation.update', { id, updates })).toMatchObject({ ok: true })
    expect(app.saved(id)).toMatchObject({ prompt: 'Read the map', bot: SAVED[id] })
  }
  expect(await listedIds(app)).toEqual(theirs)
  app.becomes('member')
  expect(await listedIds(app)).toEqual(theirs)
})

it('takes from their app what it takes from them in chat: no check command, new webhook or other bot', async () => {
  const precheck = { command: 'ls', timeoutSeconds: 5 }
  const on = [{ id: '', source: 'webhook', event: 'call', rev: 0 }]
  const app = host(true)
  const edits = async (updates: object) =>
    await app.call('automation.update', { id: 'leas', updates })
  for (const updates of [{ precheck }, { on }]) {
    expect(await edits(updates)).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  }
  expect(app.mint).not.toHaveBeenCalled()
  expect(app.saved('leas').precheck ?? null).toBeNull()
  app.becomes('full')
  expect(await edits({ precheck })).toMatchObject({ ok: true })
  const made = { ...on[0], id: 'wh-wh_aaaaaaaaaaaaaaaa', rev: 1 }
  app.mint.mockResolvedValue({ on: [made] })
  expect(await edits({ on })).toMatchObject({ ok: true })
  expect(app.saved('leas').on).toMatchObject([made])
  expect(app.mint).toHaveBeenCalledOnce()
  expect(await edits({ bot: { ...target, botId: 'ranger' } })).toMatchObject({
    ok: false,
    error: { message: 'Automation not found.' }
  })
})

it('tells of each write as it is made, also if a save fails, and of a repeated create once', async () => {
  const { automations, store } = host(false)
  const told = vi.fn()
  automations.changed = told
  const create = () =>
    automations.create({
      creationKey: 'k1',
      name: 'Weekly notes',
      prompt: 'Write the notes',
      agentId: 'codex',
      bot: target,
      rrule: '0 9 * * *',
      dtstart: 1
    })
  const flush = vi.spyOn(store, 'flushPendingOrThrowAsync')
  flush.mockRejectedValueOnce(new Error('disk full'))
  await expect(create()).rejects.toThrow('disk full')
  const [one, same] = await Promise.all([create(), create()])
  const again = await create()
  expect([same.id, again.id]).toEqual([one.id, one.id])
  expect(told.mock.calls.map(([before, after]) => [before, after.id])).toEqual([[null, one.id]])
  told.mockClear()
  // The second of two at once changes nothing any more.
  const edit = () => automations.update(one.id, { prompt: 'Write less' })
  await Promise.all([edit(), edit()])
  const prompts = told.mock.calls.map(([before, after]) => [before.prompt, after.prompt])
  expect(prompts).toEqual([
    ['Write the notes', 'Write less'],
    ['Write less', 'Write less']
  ])
  told.mockClear()
  flush.mockRejectedValueOnce(new Error('disk full'))
  await expect(automations.delete(one.id)).rejects.toThrow('disk full')
  await expect(automations.delete(one.id)).rejects.toThrow('not found')
  expect(told.mock.calls.map(([before, after]) => [before.id, after])).toEqual([[one.id, null]])
})
