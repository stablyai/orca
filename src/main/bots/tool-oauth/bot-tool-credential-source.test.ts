import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore
} from '../../../shared/secure-storage/secret-store'
import {
  commitBotToolOAuth,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../bot-tool-credentials'
import { writeToolsFile } from '../tool-relay/bot-tool-relay.test-fixtures'
import { botToolCredentialSource } from './bot-tool-credential-source'
import { setBotToolOAuthDeps } from './bot-tool-oauth'

const URL = 'https://mcp.linear.app/mcp'
const dirs: string[] = []

/** A keychain whose seals open only under the same key, as another keychain's don't. */
function useKeychain(key: string): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`${key}:${text}`, 'utf8'),
    decryptString: (cipher) => {
      const text = cipher.toString('utf8')
      if (!text.startsWith(`${key}:`)) {
        throw new Error('wrong key')
      }
      return text.slice(key.length + 1)
    },
    describeProtectionGap: () => null
  })
}

function folderWithSignedOutTool(id: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'credential-source-'))
  dirs.push(folder)
  writeToolsFile(folder, { [id]: URL })
  commitBotToolOAuth(folder, id, () => ({ url: URL, grant: 0, record: { resource: URL } }))
  return folder
}

/** What a new sign-in commits over an entry that doesn't open here. */
const replaceUnreadable = (folder: string, id: string) =>
  commitBotToolOAuth(folder, id, () => ({ url: URL, grant: 0, record: { resource: URL } }), {
    replaceUnreadable: true
  })

const ask = (folder: string, credentialId: string) =>
  botToolCredentialSource()({
    host: 'local',
    folder,
    credentialId,
    signal: new AbortController().signal
  })

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'credential-source-store-'))
  dirs.push(root)
  useBotToolCredentialsRoot(root)
  useKeychain('real')
})
afterEach(() => {
  vi.useRealTimers()
  setBotToolOAuthDeps({})
  _resetSecretStoreForTests()
  useBotToolCredentialsRoot(null)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it.each([
  { name: 'HTML', fallback: () => new Response('<html>Unavailable</html>') },
  {
    name: 'wrong-issuer metadata',
    fallback: (metadata: Record<string, unknown>) =>
      Response.json({ ...metadata, issuer: 'https://other.example' })
  }
])(
  'recovers after HTTP 429 followed by $name without replaying token successes',
  async ({ fallback }) => {
    const id = 'RpOrla4iYegm-PsV'
    const folder = folderWithSignedOutTool(id)
    const issuer = 'https://mcp.linear.app'
    const metadata = {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256']
    }
    commitBotToolOAuth(folder, id, () => ({
      url: URL,
      grant: 1,
      record: {
        resource: URL,
        issuer,
        client: { client_id: 'orca-client' },
        obtainedAt: 0,
        tokens: {
          access_token: 'expired',
          token_type: 'Bearer',
          refresh_token: 'refresh-1',
          expires_in: 1
        }
      }
    }))
    const rotated = {
      access_token: 'renewed',
      token_type: 'Bearer',
      refresh_token: 'refresh-2',
      expires_in: 3600
    }
    const responses = [
      new Response(null, { status: 429 }),
      fallback(metadata),
      Response.json(metadata),
      Response.json(rotated)
    ]
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    setBotToolOAuthDeps({
      now: () => 120_000,
      lookup: async () => ['93.184.216.34'],
      fetch: async () => responses.shift() ?? new Response(null, { status: 404 })
    })
    const refreshing = ask(folder, id)
    await vi.waitFor(() => expect(readBotToolOAuth(folder, id)?.record.tokens).toEqual(rotated))
    expect(await refreshing).toMatchObject({
      kind: 'ready',
      bearer: 'renewed',
      headers: { authorization: 'Bearer renewed' }
    })

    // Trusted fallback metadata clears the 429 before a possibly rotated token response is parsed.
    responses.push(
      new Response(null, { status: 429 }),
      Response.json(metadata),
      Response.json({ access_token: 'malformed' }),
      Response.json(metadata),
      Response.json({ ...rotated, access_token: 'replayed' })
    )
    let answer: Awaited<ReturnType<typeof ask>> | undefined
    const refused = botToolCredentialSource()({
      host: 'local',
      folder,
      credentialId: id,
      rejected: 'renewed',
      signal: new AbortController().signal
    }).then((result) => {
      answer = result
    })
    await vi.waitFor(() => expect(answer).toEqual({ kind: 'unavailable' }))
    await refused
    expect(readBotToolOAuth(folder, id)?.record.tokens).toEqual(rotated)
  }
)

it('answers a signed-out sign-in as needing one, never as a missing tool', async () => {
  const folder = folderWithSignedOutTool('RpOrla4iYegm-PsV')
  await expect(ask(folder, 'RpOrla4iYegm-PsV')).resolves.toEqual({ kind: 'sign-in-needed' })
})

it('tells an entry sealed under another keychain from a missing one, and a new sign-in replaces it', async () => {
  useKeychain('mock')
  const folder = folderWithSignedOutTool('RpOrla4iYegm-PsV')
  useKeychain('real')
  await expect(ask(folder, 'RpOrla4iYegm-PsV')).resolves.toEqual({ kind: 'unreadable' })
  // An id the tools file doesn't name is missing, whatever the store holds.
  await expect(ask(folder, 'Le-FBGCC3XgyQUgx')).resolves.toEqual({ kind: 'missing' })

  expect(replaceUnreadable(folder, 'RpOrla4iYegm-PsV')).toMatchObject({ url: URL })
  await expect(ask(folder, 'RpOrla4iYegm-PsV')).resolves.toEqual({ kind: 'sign-in-needed' })
  // One that opens is never replaced.
  expect(replaceUnreadable(folder, 'RpOrla4iYegm-PsV')).toBeUndefined()
})
