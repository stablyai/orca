import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import type { Store } from '../../persistence/loading-store/store'
import {
  createManagedAuth,
  createStore,
  testState
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import * as codexConfigMirror from '../../codex/configuration/settings/codex-config-mirror'
import * as codexHomePaths from '../../codex/configuration/homes/codex-home-paths'

function asStore(store: ReturnType<typeof createStore>): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime-home service reads only getSettings and updateSettings, which the double implements.
  return store as unknown as Store
}

const envState = vi.hoisted(() => ({ userDataDir: '', fakeHomeDir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => envState.userDataDir } }))
vi.mock(import('node:os'), async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, homedir: () => envState.fakeHomeDir || actual.homedir() }
})

// Perf contract: explicit Claude and Codex launch preparation scales O(1) per launch with zero roster scans or selection writes.
const tempDirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('explicit launch preparation scale contract (N=10 vs 10N=100)', () => {
  it('runs O(1) per explicit launch with zero pointer/settings writes and zero roster-wide scans', async () => {
    vi.spyOn(codexHomePaths, 'syncSystemCodexResourcesIntoManagedHome').mockImplementation(() => {})
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockReturnValue(true)
    const measure = async (n: number) => {
      const root = mkdtempSync(join(tmpdir(), `orca-explicit-scale-${n}-`))
      tempDirs.push(root)
      const [claudeData, userData, fakeHome] = [join(root, 'c'), join(root, 'x'), join(root, 'h')]
      ;[claudeData, userData, join(fakeHome, '.codex'), join(fakeHome, '.claude')].forEach((d) =>
        mkdirSync(d, { recursive: true })
      )
      envState.userDataDir = testState.userDataDir = userData
      envState.fakeHomeDir = testState.fakeHomeDir = fakeHome
      installFakeAppEnvironment({ getPath: () => envState.userDataDir })
      vi.stubEnv('ORCA_USER_DATA_PATH', userData)
      vi.stubEnv('HOME', fakeHome)
      vi.stubEnv('USERPROFILE', fakeHome)
      vi.stubEnv('CODEX_HOME', '')

      const claudeAccounts: ClaudeManagedAccount[] = Array.from({ length: n }, (_, i) => ({
        id: `c-${i}`,
        email: `c${i}@e`,
        managedAuthPath: '',
        authMethod: 'subscription-oauth',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }))
      let claudeSetups = 0
      const router = new ClaudeProfileRouter({
        dataRoot: claudeData,
        userHome: fakeHome,
        env: {},
        getSettings: () => ({
          claudeManagedAccounts: claudeAccounts,
          activeClaudeManagedAccountId: 'c-0',
          activeClaudeManagedAccountIdsByRuntime: { host: 'c-0', wsl: {} },
          agentStatusHooksEnabled: false,
          disabledTuiAgents: []
        }),
        runSetup: async ({ profile }) => {
          claudeSetups += 1
          mkdirSync(profile.home, { recursive: true })
          return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
        }
      })
      mkdirSync(router.accountHome('c-0'), { recursive: true })
      router.publish()
      const pointerBefore = readFileSync(router.pointerPath, 'utf8')
      const writePointerSpy = vi.spyOn(Object.getPrototypeOf(router), 'writePointer')
      const claudeRosterSpy = vi.spyOn(router, 'accountHomes')
      let claudePointerWrites = 0
      let claudeRosterScans = 0
      try {
        for (let i = 0; i < n; i += 1) {
          expect((await router.prepareAccountLaunch(`c-${i}`)).provenance).toBe(`profile:c-${i}`)
        }
        claudePointerWrites = writePointerSpy.mock.calls.length
        claudeRosterScans = claudeRosterSpy.mock.calls.length
      } finally {
        writePointerSpy.mockRestore()
        claudeRosterSpy.mockRestore()
      }
      expect(readFileSync(router.pointerPath, 'utf8')).toBe(pointerBefore)

      const codexAccounts: CodexManagedAccount[] = Array.from({ length: n }, (_, i) => ({
        id: `x-${i}`,
        email: `x${i}@e`,
        managedHomePath: createManagedAuth(userData, `x-${i}`, `{"i":${i}}`),
        managedHomeRuntime: 'host',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      }))
      const store = createStore({
        ...getDefaultSettings(fakeHome),
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: codexAccounts,
        activeCodexManagedAccountId: 'x-0',
        activeCodexManagedAccountIdsByRuntime: { host: 'x-0', wsl: {} }
      })
      const codexService = new CodexRuntimeHomeService(asStore(store))
      store.updateSettings.mockClear()
      const codexHistorySpy = vi
        .spyOn(codexService, 'prepareAccountHistory')
        .mockResolvedValue(undefined)
      const codexRosterSpy = vi.spyOn(
        Object.getPrototypeOf(codexService),
        'prepareAllAccountHistoryInBackground'
      )
      const codexOwnershipSpy = vi.spyOn(
        Object.getPrototypeOf(codexService),
        'resolveSelfContainedManagedHome'
      )
      try {
        for (let i = 0; i < n; i += 1) {
          expect(
            await codexService.prepareForCodexLaunchAsync(
              undefined,
              {},
              { targetAccountId: `x-${i}` }
            )
          ).toBe(codexAccounts[i].managedHomePath)
        }
        return [
          claudePointerWrites,
          claudeRosterScans,
          claudeSetups,
          store.updateSettings.mock.calls.length,
          codexRosterSpy.mock.calls.length,
          codexHistorySpy.mock.calls.length,
          codexOwnershipSpy.mock.calls.length
        ]
      } finally {
        codexHistorySpy.mockRestore()
        codexRosterSpy.mockRestore()
        codexOwnershipSpy.mockRestore()
      }
    }
    expect(await measure(10)).toEqual([0, 0, 10, 0, 0, 10, 20])
    expect(await measure(100)).toEqual([0, 0, 100, 0, 0, 100, 200])
  })
})
