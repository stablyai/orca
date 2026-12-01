import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'

const configReads = vi.hoisted(() => {
  const paths: string[] = []
  return { paths }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      configReads.paths.push(String(args[0]))
      return actual.readFile(...args)
    }
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      configReads.paths.push(String(args[0]))
      return actual.readFileSync(...args)
    }
  }
})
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

const UNCONFIRMED_ACCOUNT = {
  signedIn: false,
  login: null,
  planType: null,
  error: null,
  configRead: 'unconfirmed'
} as const

const UNCONFIRMED_READ = {
  payload: null,
  configLogin: null,
  retrievedAt: null,
  configRead: 'unconfirmed'
} as const

function readsOfConfig(home: string): string[] {
  const target = join(home, 'config.json')
  return configReads.paths.filter((path) => path === target)
}

it('does not open config.json and reports the account unconfirmed', async () => {
  await withCopilotHomes(async ({ home, cache }) => {
    configReads.paths.length = 0
    await mkdir(join(home, 'config.json'))
    const directory = await readCopilotCliAccount()
    const directoryUser = await readCopilotCliUser()
    await rm(join(home, 'config.json'), { recursive: true, force: true })
    const missing = await readCopilotCliAccount()
    await writeFile(join(home, 'config.json'), '{', 'utf8')
    const broken = await readCopilotCliAccount()
    await writeFile(
      join(home, 'config.json'),
      JSON.stringify({
        lastLoggedInUser: { login: 'cli-user' },
        fixtureMarker: 'fixture-marker'
      }),
      'utf8'
    )
    await writeFile(
      join(cache, 'copilot-user-cache.json'),
      JSON.stringify({
        copilotUserCache: {
          business: {
            retrievedAt: '2026-11-20T07:27:00.000Z',
            response: {
              login: 'cli-user',
              quota_snapshots: { premium_interactions: { entitlement: 6500, remaining: 440 } }
            }
          }
        }
      }),
      'utf8'
    )
    const marked = await readCopilotCliAccount()
    const markedUser = await readCopilotCliUser()
    expect(directory).toEqual(UNCONFIRMED_ACCOUNT)
    expect(missing).toEqual(UNCONFIRMED_ACCOUNT)
    expect(broken).toEqual(UNCONFIRMED_ACCOUNT)
    expect(marked).toEqual(UNCONFIRMED_ACCOUNT)
    expect(directoryUser).toEqual(UNCONFIRMED_READ)
    expect(markedUser).toEqual(UNCONFIRMED_READ)
    expect(JSON.stringify(marked)).not.toContain('fixture-marker')
    expect(JSON.stringify(markedUser)).not.toContain('fixture-marker')
    expect(marked.signedIn).toBe(false)
    expect(marked).not.toMatchObject({ configRead: 'ok' })
    expect(readsOfConfig(home)).toEqual([])
  })
})
