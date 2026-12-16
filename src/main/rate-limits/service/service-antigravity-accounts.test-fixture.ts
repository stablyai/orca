import type { runProcess } from '@orca/process-host'
import { vi, type Mock } from 'vitest'
import { AgyAccountSelection } from '../../antigravity/agy-account-selection'
import * as accountHost from '../../antigravity/native-account-host'
import { AntigravityAccountService } from '../../antigravity/native-account-service'
import type { StoredAntigravityAccount } from '../../antigravity/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/native-credential-codec'
import { createAntigravityAccountUsageRecorder } from '../providers/antigravity/antigravity-account-usage'
import * as usageFetcher from '../providers/antigravity/antigravity-usage-fetcher'
import { okUsageEnvelope } from '../providers/antigravity/antigravity-usage-fetcher.test-fixture'
import { RateLimitService } from './rate-limit-service'

const realFetch = usageFetcher.fetchAntigravityRateLimits

export const START = Date.parse('2026-12-01T12:00:00Z')

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

export function fakeCredential(email: string, sub: string, refreshToken: string): string {
  return JSON.stringify({
    authMethod: 'oauth-personal',
    token: {
      access_token: `access-${sub}`,
      refresh_token: refreshToken,
      id_token: fakeJwt({ email, sub }),
      expiry_date: START + 3_600_000
    }
  })
}

export const SAVED_ACCOUNT: StoredAntigravityAccount = {
  id: 'saved',
  email: 'saved@example.test',
  subject: null,
  authMethod: 'oauth-personal',
  credentials: fakeCredential('saved@example.test', 'sub-saved', 'ref-saved'),
  createdAt: START,
  updatedAt: START
}

/** Runs with `process.platform` reporting `platform`, restoring it afterwards. */
export async function withPlatform<T>(
  platform: NodeJS.Platform,
  run: () => Promise<T>
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { value: platform })
  try {
    return await run()
  } finally {
    Object.defineProperty(process, 'platform', original)
  }
}

export function installDirectLogin(controls: { email: string }, record: (event: string) => void) {
  const write = vi.fn(async () => {})
  const saved: StoredAntigravityAccount[] = []
  let vaultReads = 0
  const selection = new AgyAccountSelection()
  const service = new AntigravityAccountService(
    {
      read: async () => {
        vaultReads += 1
        const vault = { selectedAccountId: null, accounts: saved }
        selection.note(vault)
        return vault
      },
      write
    },
    {
      read: async () => {
        record('prompt')
        return null
      },
      readWithoutPrompt: async () => {
        record(controls.email)
        return {
          credential: parseAntigravityNativeCredential(
            JSON.stringify({
              auth_method: 'oauth-personal',
              id_token_email: controls.email,
              token: { access_token: 'synthetic' }
            })
          )
        }
      },
      write
    }
  )
  vi.spyOn(accountHost, 'getAntigravityAccountVaultPath').mockReturnValue('/test/vault')
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockImplementation(async () => {
    record('service')
    return service
  })
  return { selection, write, saved, vaultReads: () => vaultReads }
}

export class UsageService extends RateLimitService {
  poll(signal = new AbortController().signal) {
    return this.runAntigravityUsageFetchCycle(signal)
  }

  supersede() {
    this.antigravityFetchGeneration++
  }

  generation() {
    return this.antigravityFetchGeneration
  }
}

export function createDirectHost(fetchMock: Mock<typeof realFetch>) {
  return (platform?: NodeJS.Platform) => directHost(fetchMock, platform)
}

async function directHost(fetchMock: Mock<typeof realFetch>, platform: NodeJS.Platform = 'darwin') {
  const events: string[] = []
  const controls: {
    email: string
    version: string
    available: boolean
    signInRequired: boolean
    guestAgy: boolean
    presence: 'present' | 'absent' | 'locked'
    running: boolean
    onEvent: (event: string) => void
  } = {
    email: 'alice@example.test',
    version: '1.5.22',
    available: true,
    signInRequired: false,
    guestAgy: false,
    presence: 'present',
    running: false,
    onEvent: (_event: string) => {}
  }
  function record(event: string) {
    events.push(event)
    controls.onEvent(event)
  }
  const { selection, write, saved, vaultReads } = installDirectLogin(controls, record)
  const runCommand: typeof runProcess = async (spec) => {
    const version = spec.args?.[0] === '--version'
    record(version ? 'version' : 'usage')
    const signIn = !version && controls.signInRequired
    return {
      code: signIn ? 1 : 0,
      signal: null,
      stdout: version ? controls.version : signIn ? '' : okUsageEnvelope(),
      stderr: signIn ? 'Authentication required. Please visit the URL https://example.test' : '',
      timedOut: false
    }
  }
  fetchMock.mockImplementation((options) =>
    realFetch({
      ...options,
      platform,
      runCommand,
      resolveEnvironment: async () => ({ PATH: '/bin', HTTPS_PROXY: 'http://proxy.test' }),
      resolveCommand: async () => {
        record('resolve')
        return controls.available ? process.execPath : null
      },
      checkCredentialPresence: async () => {
        record('presence')
        return controls.presence
      },
      isWslDistroRunning: async () => controls.running,
      runWslCommand: async (spec) => {
        if (controls.guestAgy && !spec.script) {
          return {
            ...(await runCommand({ program: 'agy', args: spec.args })),
            environmentResolved: true
          }
        }
        record(spec.script ? 'guest-file' : 'guest-version')
        return {
          code: spec.script ? 0 : 127,
          environmentResolved: true,
          stdout: '',
          stderr: '',
          timedOut: false
        }
      }
    })
  )
  const rate = new UsageService()
  const recorder = createAntigravityAccountUsageRecorder()
  rate.setAntigravityAccountUsageRecorder(recorder)
  await rate.syncAntigravityAccountsSnapshot()
  return { rate, recorder, controls, events, selection, write, saved, vaultReads }
}
