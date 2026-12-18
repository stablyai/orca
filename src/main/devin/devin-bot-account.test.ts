import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { BotSchema } from '../../shared/bot-types'
import { makeTestBot } from '../../shared/bots/bot.test-fixture'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { BotUpdate } from '../../shared/rpc-contract/bots-lifecycle-params'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import { updateBot } from '../runtime/rpc/methods/bots-update'
import type { RpcContext } from '../runtime/rpc/core'
import { ManagedDataAccountService } from '../managed-data-accounts/service'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { devinAcpAccountBinding } from './devin-acp-account-binding'
import {
  assertDevinBotAccount,
  matchesDevinBotHome,
  requireDevinBotHome
} from './devin-bot-account'

const root = () => mkdtempSync(join(tmpdir(), 'devin-bots-'))
let directory: string
afterEach(() => {
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function profiles() {
  directory = root()
  const service = new ManagedDataAccountService(join(directory, 'profiles'))
  const source = join(directory, 'source')
  mkdirSync(join(source, 'devin'), { recursive: true })
  const add = async (label: string) => {
    writeFileSync(join(source, 'devin', 'credentials.toml'), `windsurf_api_key = "${label}"`)
    const state = await service.add('devin', source, label)
    return state.accounts.at(-1)!.id
  }
  return { service, first: await add('first'), second: await add('second') }
}

it('persists only the chosen home’s pin across agent edits and clears it explicitly', () => {
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const bot = makeTestBot()
  const { updates } = BotUpdate.parse({
    botId: bot.id,
    updates: { devinAccountId: id.toUpperCase() }
  })
  const saved = BotSchema.parse(applyBotUpdates(applyBotUpdates(bot, updates), { agent: 'devin' }))
  const other = makeTestBot({ id: 'other', folderWorkspaceId: 'w2' })
  const lookup = createBotLookupIndex(() => [saved, other])
  expect(lookup.byHome('folder:w1')?.devinAccountId).toBe(id)
  expect(lookup.byHome('folder:w2')?.devinAccountId).toBeUndefined()
  expect(lookup.byHome('worktree:other')).toBeNull()
  expect(applyBotUpdates(saved, { devinAccountId: null })).not.toHaveProperty('devinAccountId')
  expect(
    BotUpdate.safeParse({ botId: bot.id, updates: { devinAccountId: 'missing' } }).success
  ).toBe(false)
})

it('folds Windows path spelling only for matching Devin account bindings', () => {
  const home = { variable: 'APPDATA', path: 'C:\\Profiles\\Blue' }
  expect(matchesDevinBotHome(home, { ...home, path: 'c:/profiles/blue/' })).toBe(true)
  expect(matchesDevinBotHome(home, { ...home, path: 'c:/profiles/green' })).toBe(false)
  expect(matchesDevinBotHome(home, { ...home, variable: 'XDG_DATA_HOME' })).toBe(false)
  const posix = { variable: 'XDG_DATA_HOME', path: '/profiles/Blue' }
  expect(matchesDevinBotHome(posix, { ...posix, path: '/profiles/blue' })).toBe(false)
})

// Saving profiles needs the Windows ACL addon.
it.skipIf(process.platform === 'win32')(
  'isolates chat stores without moving the selection or migrating existing conversations',
  async () => {
    const { service, first, second } = await profiles()
    const binding = devinAcpAccountBinding(() => service)
    const home = await requireDevinBotHome(first, null, service)
    const original = await binding.resolve({ launchEnv: {}, stateDirectory: directory })
    expect(binding.environment(home, {}).XDG_DATA_HOME).toBe(
      join(directory, 'profiles', 'devin', first, 'data')
    )
    expect(binding.environment(original, {}).XDG_DATA_HOME).toBe(
      join(directory, 'profiles', 'devin', second, 'data')
    )
    expect(await requireDevinBotHome(first, null, service, 'win32')).toEqual({
      variable: 'APPDATA',
      path: home.path
    })
    const record = agentSessionRecordFixture({
      sessionId: 'existing',
      provider: 'devin',
      accountHome: original
    })
    await assertDevinBotAccount(undefined, record, service)
    await assertDevinBotAccount(second, record, service)
    await expect(assertDevinBotAccount(first, record, service)).rejects.toThrow(
      'different Devin account'
    )
    expect(record.accountHome).toEqual(original)
    expect(service.list('devin').activeAccountId).toBe(second)
  }
)

it.skipIf(process.platform === 'win32')(
  'refuses a signed-out, damaged or removed pin even with another usable account selected',
  async () => {
    const { service, first, second } = await profiles()
    const home = await requireDevinBotHome(first, null, service)
    const record = agentSessionRecordFixture({
      sessionId: 'saved',
      provider: 'devin',
      accountHome: home
    })
    const send = () => assertDevinBotAccount(first, record, service)
    await service.markSignedOut('devin', first, 1)
    await expect(send()).rejects.toThrow('unavailable')
    await service.markSignedOut('devin', first)
    await send()
    await expect(requireDevinBotHome(first, 'guest', service)).rejects.toThrow('host')
    const file = join(home.path, 'devin', 'credentials.toml')
    writeFileSync(file, '')
    await expect(send()).rejects.toThrow('unavailable')
    rmSync(file)
    await expect(send()).rejects.toThrow('unavailable')
    await service.remove('devin', first)
    await expect(send()).rejects.toThrow('unavailable')
    await expect(requireDevinBotHome(first, null, service)).rejects.toThrow('unavailable')
    expect(service.list('devin').activeAccountId).toBe(second)
  }
)

it('accepts a local CLI reset but refuses shared and paired agent access to the pin', async () => {
  const bot = makeTestBot({ devinAccountId: '11111111-1111-4111-8111-111111111111' })
  const params = BotUpdate.parse({ botId: bot.id, updates: { devinAccountId: null } })
  const bots = {
    update: async (_id: string, edit: (current: typeof bot) => typeof params.updates) =>
      applyBotUpdates(bot, edit(bot))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resetting a pin reads only bots.update.
  const runtime = { bots } as unknown as RpcContext['runtime']
  const local = { runtime, caller: { kind: 'local-cli' as const } }
  const result = await updateBot(params, local)
  expect(result.bot).not.toHaveProperty('devinAccountId')
  await expect(
    updateBot(params, {
      ...local,
      callerScope: { kind: 'bot-share', botId: bot.id, accountId: 'fixture' }
    })
  ).rejects.toThrow('Only the owner')
  await expect(
    updateBot(params, {
      runtime,
      caller: { kind: 'paired-device', deviceId: 'fixture', agent: true }
    })
  ).rejects.toThrow('Only the owner')
})
