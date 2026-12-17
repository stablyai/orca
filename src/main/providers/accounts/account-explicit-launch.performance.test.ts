import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type * as AccountTypes from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import type { Store } from '../../persistence/loading-store/store'
import * as harness from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import * as codexConfigMirror from '../../codex/configuration/settings/codex-config-mirror'
import * as codexHomePaths from '../../codex/configuration/homes/codex-home-paths'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime-home service uses only getSettings/updateSettings.
const asStore = (s: ReturnType<typeof harness.createStore>) => s as unknown as Store
const envState = vi.hoisted(() => ({ userDataDir: '', fakeHomeDir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => envState.userDataDir } }))
vi.mock(import('node:os'), async (orig) => {
  const a = await orig()
  return { ...a, homedir: () => envState.fakeHomeDir || a.homedir() }
})

// Perf contract: explicit Claude and Codex launch preparation scales O(1) per launch with zero roster scans or selection writes.
const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
})

describe('explicit launch preparation scale contract (N=10 vs 10N=100)', () => {
  it('runs O(1) per explicit launch with zero pointer/settings writes and zero roster-wide scans', async () => {
    vi.spyOn(codexHomePaths, 'syncSystemCodexResourcesIntoManagedHome').mockImplementation(() => {})
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockReturnValue(true)
    const ts = { createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }
    const measure = async (n: number) => {
      const root = mkdtempSync(join(tmpdir(), `orca-explicit-scale-${n}-`))
      dirs.push(root)
      const [cData, uData, home] = [join(root, 'c'), join(root, 'x'), join(root, 'h')]
      ;[cData, uData, join(home, '.codex'), join(home, '.claude')].forEach((d) =>
        mkdirSync(d, { recursive: true })
      )
      envState.userDataDir = harness.testState.userDataDir = uData
      envState.fakeHomeDir = harness.testState.fakeHomeDir = home
      installFakeAppEnvironment({ getPath: () => envState.userDataDir })
      vi.stubEnv('ORCA_USER_DATA_PATH', uData)
      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      vi.stubEnv('CODEX_HOME', '')
      const cAccts: AccountTypes.ClaudeManagedAccount[] = Array.from({ length: n }, (_, i) => ({
        id: `c-${i}`,
        email: `c${i}@e`,
        managedAuthPath: '',
        authMethod: 'subscription-oauth',
        ...ts
      }))
      let cSetups = 0
      const router = new ClaudeProfileRouter({
        dataRoot: cData,
        userHome: home,
        env: {},
        getSettings: () => ({
          claudeManagedAccounts: cAccts,
          activeClaudeManagedAccountId: 'c-0',
          activeClaudeManagedAccountIdsByRuntime: { host: 'c-0', wsl: {} },
          agentStatusHooksEnabled: false,
          disabledTuiAgents: []
        }),
        runSetup: async ({ profile }) => {
          cSetups += 1
          mkdirSync(profile.home, { recursive: true })
          return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
        }
      })
      mkdirSync(router.accountHome('c-0'), { recursive: true })
      router.publish()
      const ptr = readFileSync(router.pointerPath, 'utf8')
      const cSpies = [
        vi.spyOn(Object.getPrototypeOf(router), 'writePointer'),
        vi.spyOn(router, 'accountHomes')
      ]
      let cCounts: number[] = []
      try {
        for (let i = 0; i < n; i += 1) {
          expect((await router.prepareAccountLaunch(`c-${i}`)).provenance).toBe(`profile:c-${i}`)
        }
        cCounts = cSpies.map((s) => s.mock.calls.length)
      } finally {
        cSpies.forEach((s) => s.mockRestore())
      }
      expect(readFileSync(router.pointerPath, 'utf8')).toBe(ptr)
      const xAccts: AccountTypes.CodexManagedAccount[] = Array.from({ length: n }, (_, i) => ({
        id: `x-${i}`,
        email: `x${i}@e`,
        managedHomePath: harness.createManagedAuth(uData, `x-${i}`, `{"i":${i}}`),
        managedHomeRuntime: 'host',
        ...ts
      }))
      const store = harness.createStore({
        ...getDefaultSettings(home),
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: xAccts,
        activeCodexManagedAccountId: 'x-0',
        activeCodexManagedAccountIdsByRuntime: { host: 'x-0', wsl: {} }
      })
      const svc = new CodexRuntimeHomeService(asStore(store))
      store.updateSettings.mockClear()
      const p = Object.getPrototypeOf(svc)
      const xSpies = [
        vi.spyOn(p, 'prepareAllAccountHistoryInBackground'),
        vi.spyOn(svc, 'prepareAccountHistory').mockResolvedValue(undefined),
        vi.spyOn(p, 'resolveSelfContainedManagedHome')
      ]
      try {
        for (let i = 0; i < n; i += 1) {
          const id = `x-${i}`
          const out = await svc.prepareForCodexLaunchAsync(undefined, {}, { targetAccountId: id })
          expect(out).toBe(xAccts[i].managedHomePath)
        }
        const xCounts = xSpies.map((s) => s.mock.calls.length)
        return [...cCounts, cSetups, store.updateSettings.mock.calls.length, ...xCounts]
      } finally {
        xSpies.forEach((s) => s.mockRestore())
      }
    }
    expect(await measure(10)).toEqual([0, 0, 10, 0, 0, 10, 20])
    expect(await measure(100)).toEqual([0, 0, 100, 0, 0, 100, 200])
  })
})
