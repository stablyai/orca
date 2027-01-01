import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { type Mock, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { ClaudeAccountService } from '../claude-accounts/service'
import { CodexAccountService } from '../codex-accounts/service'
import type { Store } from '../persistence/loading-store/store'

export function makeStore(optedIn: boolean | null, installId = 'install-sign-in-test'): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    telemetry: { installId, optedIn, existedBeforeTelemetryRelease: false }
  }
  const stub = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
    },
    getActivityBarPosition: () => 'left',
    parts: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the Store methods called by account services and telemetry.
  return stub as unknown as Store
}

export function saveClaudeLogin(dir: string) {
  writeFileSync(
    join(dir, '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: 'a@x.test' } })
  )
  writeFileSync(
    join(dir, '.credentials.json'),
    JSON.stringify({ claudeAiOauth: { accessToken: 't', refreshToken: 'r' } })
  )
}

export function makeClaudeService(
  store: Store,
  root: string,
  runLogin: ConstructorParameters<typeof ClaudeAccountService>[3],
  prepare?: () => Promise<void>
) {
  const folder = (id: string) => {
    const dir = join(root, id)
    mkdirSync(dir, { recursive: true })
    return { configDir: dir, readPath: dir }
  }
  const rateLimits = {
    evictInactiveClaudeCache: () => {},
    refreshForClaudeAccountChange: () => Promise.resolve()
  }
  const runtimeAuth = {
    getRuntimeConfigDir: () => root,
    prepareAccountFolder: async (id: string) => {
      await prepare?.()
      return folder(id)
    },
    removeAccountFolder: async () => {},
    syncForCurrentSelection: async () => ({ outcome: 'moved' as const }),
    router: {
      userHome: root,
      userConfigDir: () => root,
      accountHome: (id: string) => join(root, id),
      systemDefaultHome: () => root,
      systemDefaultLoginAsync: async () => null,
      coveredBySystemDefault: () => false
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake boundaries for ClaudeAccountService tests.
  return new ClaudeAccountService(store, rateLimits as never, runtimeAuth as never, runLogin)
}

export function makeCodexService(
  store: Store,
  resolveBase?: ConstructorParameters<typeof CodexAccountService>[4]
) {
  const rateLimits = { refreshForCodexAccountChange: async () => {} }
  const runtimeHome = {
    clearLastWrittenAuthJson: () => {},
    syncForCurrentSelection: () => {},
    whenRunningAccountHistoryPassEnds: async () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake boundaries for CodexAccountService copy-link test.
  const fixtures = [store, rateLimits as never, runtimeHome as never] as const
  return new CodexAccountService(...fixtures, undefined, resolveBase)
}

type FakeAgyChild = EventEmitter &
  Record<'stdout' | 'stderr' | 'stdin', PassThrough> & { kill: Mock }

export const fakeAgyChild = (): FakeAgyChild =>
  Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    kill: vi.fn()
  })
