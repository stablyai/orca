import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { _resetSecretStoreForTests } from '../../shared/secure-storage/secret-store'
import { setMainHttpClient } from '../network/http-client'
import { listOrganisationIdentities } from '../quibo-control-room/org-stable-ids'
import { RuntimeNotionCommands } from '../runtime/integrations/notion/runtime-notion-commands'
import { assignSharedConnection } from './organisation-connections'
import {
  ACME,
  BIRCH,
  createTwoOrganisationWorld,
  mappingFor
} from './organisation-connections.test-fixture'

const SHARED_FILES = ['notion-connection.json', 'notion-token.enc', 'notion-task-mappings.json']
const notion = new RuntimeNotionCommands()
let home: string
let world: ReturnType<typeof createTwoOrganisationWorld>
let acme: string
let birch: string

const sharedFiles = (): string[] =>
  SHARED_FILES.map((name) => readFileSync(join(home, '.orca', name), 'base64'))
const titles = async (organisationId?: string): Promise<string[] | string> => {
  const result = await notion.notionListTasks({ repoId: null, organisationId })
  return result.ok ? result.tasks.map((task) => task.title) : result.error
}
const connectOwn = async (organisationId: string, workspace: string): Promise<void> => {
  await notion.notionConnect({ organisationId, token: `ntn_${workspace}` })
  await notion.notionSetTaskMapping({
    organisationId,
    repoId: null,
    mapping: mappingFor(workspace)
  })
}

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'quibo-notion-orgs-'))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  world = createTwoOrganisationWorld(home)
  world.setOrganisations([ACME, BIRCH])
  await notion.notionConnect({ token: 'ntn_old' })
  await notion.notionSetTaskMapping({ repoId: null, mapping: mappingFor('old') })
  ;[acme, birch] = (await listOrganisationIdentities()).map(({ id }) => id)
})

afterEach(() => {
  setMainHttpClient(null)
  _resetSecretStoreForTests()
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

it('shares the old connection untouched until the choice, then gives it to one organisation', async () => {
  const before = sharedFiles()
  world.secrets.opened = 0
  expect(await notion.notionStatus({ organisationId: birch })).toMatchObject({
    connected: true,
    scope: 'shared',
    candidates: [
      { id: acme, name: 'Acme Robotics' },
      { id: birch, name: 'Birch Studio' }
    ]
  })
  expect(world.secrets.opened).toBe(0)
  expect([await titles(acme), await titles(birch)]).toEqual([['old task'], ['old task']])
  expect(readdirSync(join(home, '.orca'))).not.toContain('quibo-notion')

  expect(await assignSharedConnection(acme)).toEqual({ ok: true })
  expect(await assignSharedConnection(birch)).toMatchObject({ ok: false })
  expect(await titles(acme)).toEqual(['old task'])
  expect(await titles(birch)).toBe('Notion is not connected.')
  world.secrets.opened = 0
  expect(await notion.notionStatus({ organisationId: birch })).toEqual({
    connected: false,
    workspace: null,
    scope: 'own'
  })
  expect(world.secrets.opened).toBe(0)
  expect(sharedFiles()).toEqual(before)
  await notion.notionDisconnect({ organisationId: acme })
  expect(sharedFiles()).toEqual(before)
})

it.each([
  ['the copied token does not open', () => (world.secrets.failOpen = true)],
  [
    'the mappings are unreadable',
    () => writeFileSync(join(home, '.orca', 'notion-task-mappings.json'), '{broken')
  ],
  [
    'the switch cannot be written',
    () => {
      // Reads as missing, and a write through it fails.
      mkdirSync(join(home, '.orca', 'quibo-notion'))
      symlinkSync(
        join(home, 'gone', 'file'),
        join(home, '.orca', 'quibo-notion', 'connections.json')
      )
    }
  ]
])('keeps the old connection in use when %s', async (_case, breakCopy) => {
  breakCopy()
  const before = sharedFiles()
  expect(await assignSharedConnection(acme)).toMatchObject({ ok: false })
  expect(sharedFiles()).toEqual(before)
  world.secrets.failOpen = false
  rmSync(join(home, '.orca', 'quibo-notion', 'connections.json'), { recursive: true, force: true })
  expect(await notion.notionStatus({ organisationId: acme })).toMatchObject({
    connected: true,
    scope: 'shared'
  })
  const copied = join(home, '.orca', 'quibo-notion', acme, 'notion-token.enc')
  expect(() => readFileSync(copied)).toThrow('ENOENT')
})

it("writes back with the token and mapping of the task's organisation", async () => {
  await connectOwn(acme, 'acme')
  await connectOwn(birch, 'birch')
  const listed = await notion.notionListTasks({ repoId: null, organisationId: acme })
  if (!listed.ok) {
    throw new Error(listed.error)
  }
  const [task] = listed.tasks
  // The other organisation is the one read last, as after a switch.
  expect(await titles(birch)).toEqual(['birch task'])
  world.requests.length = 0
  expect(
    await notion.notionUpdateTaskStatus({
      organisationId: task.organisationId,
      repoId: null,
      pageId: task.id,
      optionId: 'done-acme'
    })
  ).toMatchObject({ ok: true })
  await notion.notionAddTaskComment({
    organisationId: task.organisationId,
    pageId: task.id,
    body: 'Synthetic note'
  })
  expect(world.requests.map(({ token, method, path }) => [token, method, path])).toEqual([
    ['ntn_acme', 'GET', '/v1/data_sources/ds-acme'],
    ['ntn_acme', 'PATCH', '/v1/pages/page-acme'],
    ['ntn_acme', 'POST', '/v1/comments']
  ])
})

it('answers a request without an organisation from the old files, before and after the choice', async () => {
  const status = await notion.notionStatus({})
  expect(status).toEqual({
    connected: true,
    workspace: { botId: 'bot-old', botName: null, workspaceName: 'old' },
    credentialError: undefined,
    credentialProtection: expect.anything()
  })
  await assignSharedConnection(acme)
  await connectOwn(birch, 'birch')
  expect(await notion.notionStatus()).toEqual(status)
  const result = await notion.notionListTasks({ repoId: null })
  expect(result).toMatchObject({ ok: true, tasks: [{ id: 'page-old' }] })
  expect(JSON.stringify(result)).not.toContain('organisationId')
})

it('keeps an organisation on its own connection after a rename or a move, never its replacement', async () => {
  await connectOwn(acme, 'acme')
  await assignSharedConnection(birch)
  const moved = { ...ACME }
  for (const change of [{ name: 'Acme' }, { engineUrl: 'http://10.0.0.5:7741' }]) {
    Object.assign(moved, change)
    world.setOrganisations([BIRCH, moved])
    expect((await listOrganisationIdentities()).map(({ id }) => id)).toEqual([birch, acme])
  }
  world.setOrganisations([
    BIRCH,
    { ...moved, name: 'Cedar Labs', engineTokenFile: '/tokens/cedar' }
  ])
  const cedar = (await listOrganisationIdentities())[1].id
  expect(cedar).not.toBe(acme)
  expect(await titles(cedar)).toBe('Notion is not connected.')
  expect(await titles(acme)).toBe('This organisation is not on this computer.')
})
