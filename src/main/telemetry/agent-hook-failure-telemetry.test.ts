import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import { agentHookFailedSchema } from '../../shared/telemetry/schemas/telemetry-agent-hook-event-schemas'
import {
  advanceAgentHookAdmission,
  startAgentHookBirthProof,
  type BirthProofStore
} from '../agent-hooks/installation/agent-hook-birth-proof'
import { reportCodexHookOutcome } from '../agent-hooks/installation/agent-hook-failure-sink'
import { recordManagedHookInstallFailure } from '../agent-hooks/installation/install-telemetry'
import * as cliPresence from '../agent-hooks/installation/local-agent-cli-presence'
import {
  installManagedAgentHooks,
  removeManagedAgentHooks
} from '../agent-hooks/installation/managed-agent-hook-controls'
import {
  clearManagedAgentHookOutcomes,
  lastHookOutcome
} from '../agent-hooks/installation/managed-agent-hook-status-report'
import { claudeHookService } from '../claude/hook-service'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import { Store } from '../persistence/loading-store/store'
import { buildTerminalAgentStartHookTelemetry } from './agent-hook-telemetry'
import { initTelemetry, setOptIn, shutdownTelemetry } from './client'

type Captured = { event: string; properties: Record<string, unknown> }
type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

const captured: Captured[] = []
const ipcHandlers = new Map<string, IpcHandler>()
const tempDirs: string[] = []
let testHome = ''
const mkTemp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-hook-fail-'))
  tempDirs.push(dir)
  return dir
}
const events = (name: string) => captured.filter((m) => m.event === name).map((m) => m.properties)
const expectFailed = (...rows: Record<string, string>[]) =>
  expect(events('agent_hook_failed')).toEqual(rows.map((r) => expect.objectContaining(r)))

vi.hoisted(() =>
  Object.assign(globalThis, { ORCA_BUILD_IDENTITY: 'stable', ORCA_POSTHOG_WRITE_KEY: 'phc_test' })
)
vi.mock('node:os', async (orig) => ({ ...(await orig<typeof NodeOs>()), homedir: () => testHome }))
vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    optOut = () => Promise.resolve(void (this.optedOut = true))
    optIn = () => Promise.resolve(void (this.optedOut = false))
    capture = (m: Captured) => void captured.push(m)
    on = () => () => {}
    flush = () => Promise.resolve()
    shutdown = () => Promise.resolve()
  }
}))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: { handle: (ch: string, fn: IpcHandler) => ipcHandlers.set(ch, fn) }
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.6.0',
    getPath: () => testHome,
    isPackaged: () => false
  }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

async function startStore() {
  const base = getDefaultPersistedState('/home')
  const telemetry = {
    optedIn: true,
    installId: '11111111-1111-4111-8111-111111111111',
    existedBeforeTelemetryRelease: false
  }
  const serializedState = JSON.stringify({ ...base, settings: { ...base.settings, telemetry } })
  const store = new Store({ serializedState, skipLayoutOwnerLoadRepairs: true })
  initTelemetry(store, (start) => void Promise.resolve().then(start))
  await new Promise((r) => setImmediate(r))
  return store
}

beforeEach(() => {
  for (const k of 'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'.split(
    ' '
  )) {
    vi.stubEnv(k, '')
  }
  testHome = mkTemp()
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(testHome, '.claude'))
  captured.length = 0
  ipcHandlers.clear()
  clearManagedAgentHookOutcomes()
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await shutdownTelemetry()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('agent_hook_failed', () => {
  it('routes throws, returned errors, discovery, retried saves, skips, dedup, and Codex setup', async () => {
    const store = await startStore()
    const opts = {
      agents: ['claude'] as const,
      skipCliCheck: true,
      onInstallError: recordManagedHookInstallFailure
    }

    vi.spyOn(claudeHookService, 'install').mockRejectedValueOnce(
      Object.assign(new Error('fail /Users/alice'), { code: 'EACCES' })
    )
    await installManagedAgentHooks(store.getSettings(), opts)
    expect(events('agent_hook_install_failed')).toHaveLength(1)
    expectFailed()

    mkdirSync(join(testHome, '.claude'), { recursive: true })
    writeFileSync(join(testHome, '.claude', 'settings.json'), '{bad json')
    await installManagedAgentHooks(store.getSettings(), opts)
    await installManagedAgentHooks(store.getSettings(), opts)
    expect(events('agent_hook_install_failed')).toHaveLength(1)
    expectFailed({ step: 'setup', agent: 'claude', reason: 'invalid_file' })

    captured.length = 0
    vi.spyOn(cliPresence, 'detectLocalManagedAgentCliPresence').mockRejectedValueOnce(
      Object.assign(new Error('probe timed out'), { code: 'ETIMEDOUT' })
    )
    await installManagedAgentHooks(store.getSettings(), { ...opts, agents: ['claude', 'gemini'] })
    await installManagedAgentHooks(store.getSettings(), { ...opts, shouldContinue: () => false })
    await installManagedAgentHooks({ ...store.getSettings(), disabledTuiAgents: ['claude'] }, opts)
    expectFailed({ step: 'setup', agent: 'none', reason: 'timeout' })

    captured.length = 0
    await removeManagedAgentHooks({ agents: ['claude'] })
    expectFailed({ step: 'remove', agent: 'claude', reason: 'invalid_file' })
    reportCodexHookOutcome('installed')
    expect(lastHookOutcome('codex')).toBeUndefined()
    const start = buildTerminalAgentStartHookTelemetry(
      { settings: store.getSettings(), host: 'local', paneKey: 'p1', freshStart: true },
      'codex'
    )
    expect(start?.props).toMatchObject({ hook_setup: 'installed' })

    captured.length = 0
    let attempt = 0
    let admission: Record<string, unknown> = {}
    const birthStore: BirthProofStore = {
      profileBornThisLoad: true,
      getSettings: () => admission,
      getOnboarding: () => ({ closedAt: 1_700_000_000_000 }),
      updateSettings: (u) => void (admission = u),
      updateSettingsAndFlush: async () => {
        throw Object.assign(new Error('save'), { code: ++attempt === 1 ? 'ENOSPC' : 'EACCES' })
      }
    }
    await startAgentHookBirthProof(birthStore, {
      active: true,
      isServeMode: false,
      rootTrace: 'absent',
      readFootprint: async () => 'absent'
    })
    await advanceAgentHookAdmission(birthStore, 2)
    expectFailed({ step: 'save', agent: 'none', reason: 'disk_full' })
    await setOptIn('settings', false)
    captured.length = 0
    reportCodexHookOutcome('version')
    expectFailed()
  })

  it('rejects paths, unknown agents, and renderer IPC forgery', async () => {
    const ok = { step: 'setup', agent: 'opencode', reason: 'changed_meanwhile' }
    expect(agentHookFailedSchema.safeParse(ok).success).toBe(true)
    for (const bad of [
      { ...ok, agent: '/Users/alice/.claude/settings.json' },
      { ...ok, agent: 'unknown-agent' },
      { ...ok, reason: '/tmp/foo' }
    ]) {
      expect(agentHookFailedSchema.safeParse(bad).success).toBe(false)
    }
    registerTelemetryHandlers(await startStore())
    expect(ipcHandlers.get('telemetry:track')!({}, 'agent_hook_failed', ok)).toBe(false)
    expect(captured).toEqual([])
  })
})
