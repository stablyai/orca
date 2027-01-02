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
} from '../tools/bot-tool-credentials'
import { installFakeSealingStore } from '../tool-relay/bot-tool-relay.test-fixtures'
import { forgetSignIns, keepSignIns, sealSignIns, signInKey } from './bot-move-sign-ins'

let root: string
vi.mock('../workspaces/bot-home', () => ({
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

async function sealed(): Promise<string> {
  const made = signInKey(move)
  const reply = await sealSignIns(old, 'key' in made ? made.key! : '')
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
  expect(await keepSignIns(move, sent, next)).toEqual({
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
  expect(await keepSignIns(move, 'sealed to another key', next)).toEqual({ reason: 'changed' })
  await forgetSignIns(old, [])
  expect(tokenIn('old')).toBe('from-old')
  await keepSignIns(move, await sealed(), next)
  await forgetSignIns(old, ['tool:notes', 'tool:tasks'])
  expect([tokenIn('old'), tokenIn('new')]).toEqual([undefined, 'from-old'])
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
  const reply = await keepSignIns(move, await sealed(), next)
  await forgetSignIns(old, 'kept' in reply ? reply.kept : [])
  expect(tokenIn('old')).toBeUndefined()
  expect(JSON.parse(readFileSync(path, 'utf8')).credentials).toEqual({ notes: 'sealed:AAAA' })

  writeFileSync(path, whole)
  await keepSignIns(move, await sealed(), next)
  expect(readBotToolCredential(join(root, 'new'), 'notes')?.headers).toEqual({
    authorization: SECRET
  })
})

// The newer one may belong to another account, and the older token may already be used up.
it('leaves a sign-in that somebody made there since', async () => {
  signIn('new', 'from-new')
  await keepSignIns(move, await sealed(), next)
  expect(tokenIn('new')).toBe('from-new')
})

it('takes the place of a tool that is signed out there', async () => {
  signIn('new', null)
  await keepSignIns(move, await sealed(), next)
  expect(tokenIn('new')).toBe('from-old')
})
