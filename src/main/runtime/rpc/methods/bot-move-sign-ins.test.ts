import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { removeTreeSync } from '#shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests } from '#shared/secure-storage/secret-store'
import {
  botToolCredentialsPath,
  changeBotToolCredentials,
  commitBotToolOAuth,
  readBotToolCredential,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../../../bots/tools/bot-tool-credentials'
import { installFakeSealingStore } from '../../../bots/tool-relay/bot-tool-relay.test-fixtures'
import { forgetSignIns, keepSignIns, sealSignIns, signInKey } from './bot-move-sign-ins'

let root: string
vi.mock('../../../bots/workspaces/bot-home', () => ({
  botHomeFolder: ({ folder }: { folder: string }) => join(root, folder)
}))

const TASKS = 'https://tasks.example/mcp'
const NOTES = 'https://notes.example/mcp'
const SECRET = 'Bearer OWNER_SECRET'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the folder is read
const botIn = (folder: string) => ({ folder }) as Bot
const [old, next] = [botIn('old'), botIn('new')]
const move = {
  moveId: '5b0f2f0e-58c5-4d0e-8f3b-7c1f6f8f2a01',
  botId: 'c1b0a7de-6f0e-4d0c-9a53-0d9f5f0f4a11',
  installationId: 'a3726ef1-0613-47a4-831c-ce0764261a9e',
  targetInstallationId: 'bc7a8696-8465-4f75-b359-2ae9906c08d1',
  account: 'ada'
}
const signIn = (folder: string, token: string | null) =>
  commitBotToolOAuth(join(root, folder), 'tasks', (current) => ({
    url: TASKS,
    grant: (current?.grant ?? 0) + 1,
    record: {
      resource: TASKS,
      ...(token
        ? { tokens: { access_token: token, token_type: 'Bearer', refresh_token: 'r' } }
        : {})
    }
  }))
const tokenIn = (folder: string) =>
  readBotToolOAuth(join(root, folder), 'tasks')?.record.tokens?.access_token

let written = async () => {}
// Neither of them is asked: the bot has only tools.
const apps: Parameters<typeof keepSignIns>[3] = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nothing of it is called
  records: { update: async () => undefined, written: () => written() } as never,
  telegramHostLifecycle: null,
  larkHostLifecycle: null
}
const keep = (text: string, part = 0, of = 1) =>
  keepSignIns(move, { sealed: text, part, of }, next, apps)

async function sealed(): Promise<string> {
  const made = signInKey(move)
  const reply = await sealSignIns(old, 'key' in made ? made.key! : '', apps)
  return 'sealed' in reply ? reply.sealed : ''
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bot-move-sign-ins-'))
  useBotToolCredentialsRoot(join(root, 'credentials'))
  installFakeSealingStore()
  changeBotToolCredentials(
    join(root, 'old'),
    new Map([['notes', { url: NOTES, headers: { authorization: SECRET } }]])
  )
  signIn('old', 'from-old')
})
afterEach(() => {
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  removeTreeSync(root)
})

// In the clear, a token would stand in every frame and error between the two computers.
it('brings what Orca signed in to, readable only for the new computer', async () => {
  const sent = await sealed()
  const text = sent + Buffer.from(sent, 'base64url').toString('latin1')
  expect(text).not.toMatch(/from-old|OWNER_SECRET/)
  expect(await keep(sent)).toEqual({
    kept: ['tool:notes', 'tool:tasks'],
    isWhole: true
  })
  expect(tokenIn('new')).toBe('from-old')
  expect(readBotToolCredential(join(root, 'new'), 'notes')?.headers).toEqual({
    authorization: SECRET
  })
})

// The answer got lost and it is asked again: then the old one must still have everything.
it('keeps it on the old computer until the new one said what it kept', async () => {
  await sealed()
  expect(await keep('sealed to another key')).toEqual({ reason: 'changed' })
  await forgetSignIns(old, [], apps)
  expect(tokenIn('old')).toBe('from-old')
  await keep(await sealed())
  await forgetSignIns(old, ['tool:notes', 'tool:tasks'], apps)
  expect([tokenIn('old'), tokenIn('new')]).toEqual([undefined, 'from-old'])
})

// One message takes 1 MiB: what a busy bot knows of its chats is more.
it('keeps what comes in pieces once all of them are there', async () => {
  const sent = await sealed()
  expect(await keep(sent.slice(0, 100), 0, 2)).toMatchObject({ kept: [] })
  expect(tokenIn('new')).toBeUndefined()
  expect(await keep(sent.slice(100), 1, 2)).toMatchObject({ kept: ['tool:notes', 'tool:tasks'] })
  expect(tokenIn('new')).toBe('from-old')
})

// A locked keychain opens nothing for a while: what wasn't sent is nowhere else.
it('leaves a credential that could not be read on the old computer, and brings it later', async () => {
  const path = botToolCredentialsPath(join(root, 'old'))
  const whole = readFileSync(path, 'utf8')
  const file = JSON.parse(whole)
  writeFileSync(
    path,
    JSON.stringify({ ...file, credentials: { ...file.credentials, notes: 'sealed:AAAA' } })
  )
  const reply = await keep(await sealed())
  await forgetSignIns(old, 'kept' in reply ? reply.kept : [], apps)
  expect(tokenIn('old')).toBeUndefined()
  expect(JSON.parse(readFileSync(path, 'utf8')).credentials).toEqual({ notes: 'sealed:AAAA' })

  writeFileSync(path, whole)
  await keep(await sealed())
  expect(readBotToolCredential(join(root, 'new'), 'notes')?.headers).toEqual({
    authorization: SECRET
  })
})

// A stop right after would leave them without the settings that use them, and the old one without both.
it('confirms nothing before the settings are on disk', async () => {
  written = () => Promise.reject(new Error('disk full'))
  await expect(keep(await sealed())).rejects.toThrow('disk full')
  written = async () => {}
  expect(await keep(await sealed())).toMatchObject({ kept: ['tool:notes', 'tool:tasks'] })
})

// The newer one may belong to another account, and the older token may already be used up.
it('leaves a sign-in that somebody made there since', async () => {
  signIn('new', 'from-new')
  await keep(await sealed())
  expect(tokenIn('new')).toBe('from-new')
})

it('takes the place of a tool that is signed out there', async () => {
  signIn('new', null)
  await keep(await sealed())
  expect(tokenIn('new')).toBe('from-old')
})
