import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  copilotAccountFromFiles,
  readCopilotCliAccount,
  readCopilotCliUser,
  selectCopilotCliUserPayload
} from './copilot-cli-user-cache'

async function withCopilotHomes(
  run: (paths: { home: string; cache: string }) => Promise<void>
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'copilot-cli-'))
  const home = join(root, 'home')
  const cache = join(root, 'cache')
  await mkdir(home)
  await mkdir(cache)
  const previousHome = process.env.COPILOT_HOME
  const previousCache = process.env.COPILOT_CACHE_HOME
  process.env.COPILOT_HOME = home
  process.env.COPILOT_CACHE_HOME = cache
  try {
    await run({ home, cache })
  } finally {
    if (previousHome === undefined) {
      delete process.env.COPILOT_HOME
    } else {
      process.env.COPILOT_HOME = previousHome
    }
    if (previousCache === undefined) {
      delete process.env.COPILOT_CACHE_HOME
    } else {
      process.env.COPILOT_CACHE_HOME = previousCache
    }
    await rm(root, { recursive: true, force: true })
  }
}

const cache = {
  copilotUserCache: {
    free: {
      retrievedAt: '2026-11-20T07:00:00.000Z',
      response: {
        login: 'other-user',
        quota_snapshots: { premium_interactions: { entitlement: 0 } }
      }
    },
    business: {
      retrievedAt: '2026-11-20T07:27:00.000Z',
      response: {
        login: 'cli-user',
        quota_snapshots: { premium_interactions: { entitlement: 6500 } }
      }
    }
  }
}

it('selects the Copilot CLI login when gh is a different account', () => {
  expect(selectCopilotCliUserPayload(cache, 'cli-user')).toMatchObject({ login: 'cli-user' })
  expect(selectCopilotCliUserPayload(cache, 'other-user')).toMatchObject({ login: 'other-user' })
})

it('reports the CLI login without reading a token', () => {
  expect(
    copilotAccountFromFiles(
      { lastLoggedInUser: { host: 'https://github.com', login: 'cli-user' } },
      cache
    )
  ).toEqual({ signedIn: true, login: 'cli-user', planType: null })
  expect(copilotAccountFromFiles(null, null)).toEqual({
    signedIn: false,
    login: null,
    planType: null
  })
})

it('falls back to the account that has an AIC allowance', () => {
  expect(selectCopilotCliUserPayload(cache, null)).toMatchObject({ login: 'cli-user' })
  expect(selectCopilotCliUserPayload({ copilotUserCache: {} }, null)).toBeNull()
})

it('does not treat a cache login as a sign-in when config names none', () => {
  expect(copilotAccountFromFiles(null, cache)).toEqual({
    signedIn: false,
    login: null,
    planType: null
  })
  expect(copilotAccountFromFiles({ lastLoggedInUser: { login: 12 } }, cache)).toEqual({
    signedIn: false,
    login: null,
    planType: null
  })
})

it('does not use another account allowance when the configured login has no cache', () => {
  const otherAccountWithAllowance = {
    copilotUserCache: {
      business: {
        retrievedAt: '2026-11-20T07:27:00.000Z',
        response: {
          login: 'other-user',
          quota_snapshots: { premium_interactions: { entitlement: 6500 } }
        }
      }
    }
  }
  expect(selectCopilotCliUserPayload(otherAccountWithAllowance, 'cli-user')).toBeNull()
  expect(selectCopilotCliUserPayload(otherAccountWithAllowance, null)).toMatchObject({
    login: 'other-user'
  })
})

const SIGNED_OUT = {
  signedIn: false,
  login: null,
  planType: null,
  error: null,
  configRead: 'ok'
} as const

it('keeps a directory where config.json should be distinct from being signed out', async () => {
  await withCopilotHomes(async ({ home }) => {
    await mkdir(join(home, 'config.json'))
    const directory = await readCopilotCliAccount()
    const user = await readCopilotCliUser()
    await rm(join(home, 'config.json'), { recursive: true, force: true })
    const missing = await readCopilotCliAccount()
    expect(directory.configRead).toBe('read-error')
    expect(directory.error).toBe('Copilot config.json could not be read (EISDIR)')
    expect(directory.signedIn).toBe(false)
    expect(user).toEqual({
      payload: null,
      configLogin: null,
      retrievedAt: null,
      configRead: 'read-error'
    })
    expect(missing).toEqual(SIGNED_OUT)
    expect(directory).not.toEqual(missing)
    expect(await readCopilotCliUser()).toBeNull()
  })
})

it('keeps a config.json parse failure distinct from being signed out', async () => {
  await withCopilotHomes(async ({ home }) => {
    await writeFile(join(home, 'config.json'), '', 'utf8')
    const empty = await readCopilotCliAccount()
    await writeFile(join(home, 'config.json'), 'not-json', 'utf8')
    const broken = await readCopilotCliAccount()
    expect((await readCopilotCliUser())?.configRead).toBe('parse-error')
    await writeFile(join(home, 'config.json'), '{}', 'utf8')
    const unsigned = await readCopilotCliAccount()
    expect(empty.configRead).toBe('parse-error')
    expect(broken).toMatchObject({
      signedIn: false,
      error: 'Copilot config.json could not be parsed',
      configRead: 'parse-error'
    })
    expect(empty).not.toEqual(SIGNED_OUT)
    expect(broken).not.toEqual(SIGNED_OUT)
    expect(unsigned).toEqual(SIGNED_OUT)
    expect(await readCopilotCliUser()).toBeNull()
  })
})

it('parses the whole Copilot CLI config document and rejects a prefix before the object', async () => {
  await withCopilotHomes(async ({ home }) => {
    const configPath = join(home, 'config.json')
    // Fixtures and the reader use strict JSON. Whitespace is allowed; a leading comment is not.
    await writeFile(
      configPath,
      `\n  ${JSON.stringify({ lastLoggedInUser: { login: 'cli-user' } })}\n`,
      'utf8'
    )
    expect(await readCopilotCliAccount()).toMatchObject({
      signedIn: true,
      login: 'cli-user',
      configRead: 'ok',
      error: null
    })
    for (const text of ['null\n{}', 'null', '[]', '// note\n{}']) {
      await writeFile(configPath, text, 'utf8')
      const account = await readCopilotCliAccount()
      expect(account.configRead).toBe('parse-error')
      expect(account).not.toEqual(SIGNED_OUT)
      expect((await readCopilotCliUser())?.configRead).toBe('parse-error')
    }
  })
})

it('does not treat a cache read failure as a config sign-in failure', async () => {
  await withCopilotHomes(async ({ home, cache }) => {
    await writeFile(
      join(home, 'config.json'),
      JSON.stringify({ lastLoggedInUser: { login: 'cli-user' } }),
      'utf8'
    )
    await mkdir(join(cache, 'copilot-user-cache.json'))
    expect(await readCopilotCliAccount()).toEqual({
      signedIn: true,
      login: 'cli-user',
      planType: null,
      error: null,
      configRead: 'ok'
    })
    expect(await readCopilotCliUser()).toEqual({
      payload: null,
      configLogin: 'cli-user',
      retrievedAt: null,
      configRead: 'ok'
    })
  })
})

it('passes the cache entry retrieval time through and drops an unparseable one', async () => {
  await withCopilotHomes(async ({ cache }) => {
    const retrievedAt = '2026-11-20T07:27:00.000Z'
    const writeCache = async (stamp: string): Promise<void> => {
      await writeFile(
        join(cache, 'copilot-user-cache.json'),
        JSON.stringify({
          copilotUserCache: {
            business: {
              retrievedAt: stamp,
              response: {
                login: 'cli-user',
                copilot_plan: 'business',
                quota_snapshots: { premium_interactions: { entitlement: 6500 } }
              }
            }
          }
        }),
        'utf8'
      )
    }
    await writeCache(retrievedAt)
    const stored = await readCopilotCliUser()
    expect(stored?.retrievedAt).toBe(Date.parse(retrievedAt))
    expect(stored?.payload).toMatchObject({ login: 'cli-user' })
    expect(stored?.configLogin).toBeNull()
    expect(stored?.configRead).toBe('ok')
    await writeCache('not-a-date')
    const unparsed = await readCopilotCliUser()
    expect(unparsed?.retrievedAt).toBeNull()
    expect(unparsed?.payload).toMatchObject({ login: 'cli-user' })
  })
})
