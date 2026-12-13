import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import { botToolCredentialsTransaction, useBotToolCredentialsRoot } from '../bot-tool-credentials'
import { botHomeMoveJournalPath } from '../bot-home-move-journal'
import { now, type BotToolOAuthKey } from './bot-tool-oauth'
import type * as OAuthSignIn from './bot-tool-oauth-sign-in'
import { createBotToolSignIn, type BotToolSignInAttempt } from './bot-tool-oauth-sign-in'
import { signOutBotTool } from './bot-tool-oauth-revoke'
import { cancelBotToolSignInAttempt, startBotToolSignInAttempt } from './bot-tool-sign-in-attempts'

const { begin } = vi.hoisted(() => ({ begin: vi.fn() }))
vi.mock('./bot-tool-oauth-sign-in', async (importOriginal) => ({
  ...(await importOriginal<typeof OAuthSignIn>()),
  beginBotToolSignIn: begin
}))

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
let key: BotToolOAuthKey

beforeEach(async () => {
  useBotToolCredentialsRoot(tempDir('bot-tool-attempts-store-'))
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8'),
    decryptString: (cipher) => cipher.toString('utf8'),
    describeProtectionGap: () => null
  })
  key = { folder: join(tempDir('bot-home-'), 'home'), credentialId: 'cred-0001' }
  await createBotToolSignIn(key, 'https://app.example/mcp')
  begin.mockImplementation(
    async (_key: BotToolOAuthKey, { redirectUri }: { redirectUri: string }) =>
      ({
        key,
        id: 'attempt-1',
        state: 'state-1',
        authorizationUrl: 'https://app.example/authorize',
        redirectUri,
        issuer: 'https://app.example',
        expiresAt: now() + 600_000,
        cancel: vi.fn(),
        complete: vi.fn(),
        owns: () => false,
        completeFromCallback: vi.fn()
      }) satisfies BotToolSignInAttempt
  )
})

afterEach(() => {
  useBotToolCredentialsRoot(null)
  _resetSecretStoreForTests()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('a routed start signed out while it answers fails instead of waiting forever', async () => {
  // Another write to the bot's credentials holds the queue, so the start's status write and the
  // sign-out queued behind it run back to back once it lets go.
  const held = Promise.withResolvers<void>()
  void botToolCredentialsTransaction(key.folder, () => held.promise)
  const starting = startBotToolSignInAttempt('device', key, 'routed')
  await vi.waitFor(() => expect(begin).toHaveBeenCalled())
  await new Promise((resolve) => setImmediate(resolve))
  const signedOut = signOutBotTool(key)
  held.resolve()
  const view = await starting
  await signedOut

  expect(view).toMatchObject({ state: 'failed', code: 'no-tool' })
  expect(cancelBotToolSignInAttempt('device', view.flowId)).toMatchObject({ state: 'failed' })
})

it('uses callerLoopbackPort for paste-mode redirectUri when provided', async () => {
  const view = await startBotToolSignInAttempt('device', key, 'paste', {
    callerLoopbackPort: 45_123
  })
  expect(view).toMatchObject({
    state: 'waiting',
    redirectUri: 'http://127.0.0.1:45123/callback'
  })
  expect(begin).toHaveBeenCalledWith(
    key,
    expect.objectContaining({ redirectUri: 'http://127.0.0.1:45123/callback' })
  )
  cancelBotToolSignInAttempt('device', view.flowId)
})

it('aborts a sign-in when its final credential barrier rejects', async () => {
  const attempt = await begin(key, { redirectUri: 'http://127.0.0.1:45123/callback' })
  // beginFlowSignIn has already cleared the status; reject the subsequent start barrier.
  const flowModule = await import('./bot-tool-sign-in-flows')
  const spy = vi.spyOn(flowModule, 'beginFlowSignIn').mockImplementation(async () => {
    writeFileSync(
      botHomeMoveJournalPath(dirname(key.folder)),
      JSON.stringify({
        version: 1,
        botId: 'bot',
        workspaceId: 'folder:bot',
        from: basename(key.folder),
        to: 'target',
        phase: 'prepared'
      })
    )
    return attempt
  })
  try {
    const view = await startBotToolSignInAttempt('device', key, 'paste')
    expect(view.state).toBe('failed')
    expect(attempt.cancel).toHaveBeenCalled()
  } finally {
    spy.mockRestore()
    rmSync(botHomeMoveJournalPath(dirname(key.folder)), { force: true })
  }
})
