import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readCopilotCliAccount, readCopilotCliUser } from './copilot-cli-user-cache'
import { fetchCopilotRateLimits } from './copilot-usage-fetcher'
import { COPILOT_UNCONFIRMED_TEXT } from '../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'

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

const POLLED_AT = 1_700_000_000_000

it('does not open config.json on the account or usage path', async () => {
  const root = await mkdtemp(join(tmpdir(), 'copilot-unconfirmed-'))
  const home = join(root, 'home')
  await mkdir(home)
  const target = join(home, 'config.json')
  await writeFile(
    target,
    JSON.stringify({
      lastLoggedInUser: { login: 'cli-user' },
      fixtureMarker: 'fixture-marker'
    })
  )
  const previousHome = process.env.COPILOT_HOME
  process.env.COPILOT_HOME = home
  configReads.paths.length = 0
  try {
    const usage = await fetchCopilotRateLimits({ now: () => POLLED_AT })
    const account = await readCopilotCliAccount()
    const user = await readCopilotCliUser()
    expect(configReads.paths.filter((path) => path === target)).toEqual([])
    expect(usage.status).toBe('ok')
    expect(usage.error).toBeNull()
    expect(usage.updatedAt).toBe(POLLED_AT)
    expect(usage.session).toBeNull()
    expect(usage.buckets).toBeUndefined()
    expect(usage.usageMetadata?.copilotUnconfirmed).toBe(true)
    expect(usage.usageMetadata?.copilotLogin).toBeUndefined()
    expect(account.configRead).toBe('unconfirmed')
    expect(user.configRead).toBe('unconfirmed')
    expect(user.payload).toBeNull()
    expect(JSON.stringify({ usage, account, user })).not.toContain('fixture-marker')
    expect(JSON.stringify(usage)).not.toContain('AIC')
  } finally {
    if (previousHome === undefined) {
      delete process.env.COPILOT_HOME
    } else {
      process.env.COPILOT_HOME = previousHome
    }
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps a refresh that is already cancelled distinct from an unconfirmed reading', async () => {
  const controller = new AbortController()
  controller.abort()
  const cancelled = await fetchCopilotRateLimits({
    signal: controller.signal,
    now: () => POLLED_AT
  })
  const unconfirmed = await fetchCopilotRateLimits({ now: () => POLLED_AT })
  expect(cancelled.status).toBe('error')
  expect(cancelled.error).toBe('Copilot usage refresh was cancelled.')
  expect(cancelled.error).not.toBe('Copilot usage request failed')
  expect(cancelled.session).toBeNull()
  expect(cancelled.buckets).toBeUndefined()
  expect(cancelled.usageMetadata?.copilotUnconfirmed).toBe(true)
  expect(cancelled.usageMetadata?.copilotLogin).toBeUndefined()
  expect(unconfirmed.status).toBe('ok')
  expect(unconfirmed.error).toBeNull()
  expect(unconfirmed.usageMetadata?.copilotUnconfirmed).toBe(true)
  expect(cancelled).not.toEqual(unconfirmed)
})

it('uses the same unconfirmed sentence the settings row shows', () => {
  expect(COPILOT_UNCONFIRMED_TEXT).toBe('Copilot account and remaining AI credits are unconfirmed.')
})
