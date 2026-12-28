import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { createCodexRuntimeHomeLaunchPreparation } from '../../configuration/homes/codex-runtime-home-launch-preparation'
import * as codexConfigMirror from '../../configuration/settings/codex-config-mirror'
import { prepareCodexPinnedLaunchHome } from '../../history/resume/codex-pinned-launch-home-preparation'
import * as hashes from '../../trust/hooks/codex-hook-hash-lookup'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { runCodexHookPassRequest } from './codex-hook-pass-worker'

function suspension() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  return {
    entered: entered.promise,
    release: release.resolve,
    pause: () => {
      entered.resolve()
      return release.promise
    }
  }
}

let refreshReplyGate: ReturnType<typeof suspension> | undefined
let activeWorkerPasses = 0
let failWorkerPasses = 0
const mockedHome = vi.hoisted(() => ({ current: '' }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => mockedHome.current || actual.homedir()
  }
})

vi.mock('../../trust/project-trust/codex-project-trust-worker-client', () => ({
  runCodexHookPassOnTrustWorker: async (request: Parameters<typeof runCodexHookPassRequest>[0]) => {
    if (failWorkerPasses > 0) {
      failWorkerPasses -= 1
      throw new Error('trust worker failed')
    }
    activeWorkerPasses += 1
    let result: Awaited<ReturnType<typeof runCodexHookPassRequest>>
    try {
      result = await runCodexHookPassRequest(request)
    } finally {
      activeWorkerPasses -= 1
    }
    if (request.mode === 'refresh' && refreshReplyGate) {
      const gate = refreshReplyGate
      refreshReplyGate = undefined
      await gate.pause()
    }
    const toError = (err: { name: string; message: string; code?: string; path?: string }) =>
      Object.assign(new Error(err.message), err)
    return {
      ...result,
      ...(result.config && 'error' in result.config
        ? { config: { error: toError(result.config.error) } }
        : {}),
      ...(result.effectsError ? { effectsError: toError(result.effectsError) } : {})
    }
  }
}))

function codexStopHook(command: string): string {
  return JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } })
}

// #82752: hooks-off Codex starts copied settings before a shared refresh copied them again,
// scaling with concurrent starts instead of running one shared copy per burst.
describe('codex hooks-off launch preparation copy counts', () => {
  let testHome = ''

  beforeEach(() => {
    hashes._internals.resetForTesting()
    testHome = mkdtempSync(join(tmpdir(), 'orca-codex-launch-copies-'))
    mockedHome.current = testHome
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(testHome, '.claude'))
    vi.stubEnv('CODEX_HOME', join(testHome, '.codex'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(testHome, 'orca-user-data'))
    vi.stubEnv('ORCA_USER_DATA_DIR', join(testHome, 'orca-user-data'))
  })

  afterEach(() => {
    hashes._internals.resetForTesting()
    refreshReplyGate = undefined
    activeWorkerPasses = 0
    failWorkerPasses = 0
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    const resolvedTmp = resolve(tmpdir())
    const resolvedHome = resolve(testHome)
    if (testHome && resolvedHome.startsWith(`${resolvedTmp}${sep}`)) {
      rmSync(testHome, { recursive: true, force: true })
    }
    testHome = ''
    mockedHome.current = ''
  })

  function hooksOffSettings() {
    return {
      ...getDefaultSettings(testHome),
      agentStatusHooksEnabled: false,
      agentHookAdmission: { version: 3 as const, phase: 'settled' as const, autoOff: true as const }
    }
  }

  function countCopies(options?: { declineMain?: boolean; failWith?: Error }) {
    const counts = { total: 0, mainThread: 0 }
    const realSync = codexConfigMirror.syncSystemConfigIntoManagedCodexHome
    vi.spyOn(codexConfigMirror, 'syncSystemConfigIntoManagedCodexHome').mockImplementation(
      (homes) => {
        counts.total += 1
        if (activeWorkerPasses === 0) {
          counts.mainThread += 1
          if (options?.declineMain) {
            return false
          }
        }
        if (options?.failWith) {
          throw options.failWith
        }
        return realSync(homes)
      }
    )
    return counts
  }

  it.each([4, 40])(
    'runs one settings copy per burst across %i concurrent selected starts with a late save',
    async (starts) => {
      const systemHomePath = join(testHome, '.codex')
      const runtimeHomePath = join(testHome, `late-save-${starts}`)
      mkdirSync(systemHomePath, { recursive: true })
      mkdirSync(runtimeHomePath, { recursive: true })

      const systemToml = join(systemHomePath, 'config.toml')
      writeFileSync(systemToml, 'model = "first"\n')
      writeFileSync(join(systemHomePath, 'hooks.json'), JSON.stringify({ hooks: {} }))

      const copies = countCopies()
      const settings = hooksOffSettings()
      const launch = createCodexRuntimeHomeLaunchPreparation({
        getSettings: () => settings,
        getRuntimeHome: () => ({
          async prepareForCodexLaunchAsync(_target, _env, options) {
            options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
            return runtimeHomePath
          }
        })
      })

      const gate = suspension()
      refreshReplyGate = gate
      const firstBurst = Promise.all(
        Array.from({ length: starts }, () => launch(undefined, undefined, { launchesCodex: true }))
      )
      await gate.entered
      expect(copies.total).toBe(1)

      writeFileSync(systemToml, 'model = "late"\n')
      const secondBurst = Promise.all(
        Array.from({ length: starts }, () => launch(undefined, undefined, { launchesCodex: true }))
      )
      gate.release()

      await Promise.all([firstBurst, secondBurst])
      expect(readFileSync(join(runtimeHomePath, 'config.toml'), 'utf8')).toContain('model = "late"')
      expect(copies).toEqual({ total: 2, mainThread: 0 })
    }
  )

  it.each([4, 40])(
    'shares one settings copy across %i concurrent pinned resumes with known hashes',
    async (starts) => {
      const systemHomePath = join(testHome, '.codex')
      const runtimeHomePath = join(testHome, `pinned-${starts}`)
      mkdirSync(systemHomePath, { recursive: true })
      mkdirSync(runtimeHomePath, { recursive: true })

      writeFileSync(join(systemHomePath, 'config.toml'), 'model = "burst"\n')
      writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo burst-hook'))
      vi.spyOn(hashes, 'readKnownCodexHookAnswer').mockReturnValue({
        kind: 'hashes',
        codexVersion: '0.177.3',
        hashes: {}
      })

      const copies = countCopies()
      const pinnedDeps = {
        getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
        getSettings: () => hooksOffSettings(),
        ensureSocketGuard: () => {}
      }

      await Promise.all(
        Array.from({ length: starts }, () =>
          prepareCodexPinnedLaunchHome(pinnedDeps, runtimeHomePath, systemHomePath)
        )
      )
      expect(copies).toEqual({ total: 1, mainThread: 0 })
    }
  )

  it.each([4, 40])(
    'attempts one settings copy across %i concurrent starts when the copy throws',
    async (starts) => {
      const systemHomePath = join(testHome, '.codex')
      const runtimeHomePath = join(testHome, `copy-throws-${starts}`)
      mkdirSync(systemHomePath, { recursive: true })
      mkdirSync(runtimeHomePath, { recursive: true })

      writeFileSync(join(systemHomePath, 'config.toml'), 'model = "next"\n')
      writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo keep-user'))

      const copies = countCopies({ failWith: new Error('forced settings failure') })
      const settings = hooksOffSettings()
      const launch = createCodexRuntimeHomeLaunchPreparation({
        getSettings: () => settings,
        getRuntimeHome: () => ({
          async prepareForCodexLaunchAsync(_target, _env, options) {
            options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
            return runtimeHomePath
          }
        })
      })

      const settled = await Promise.allSettled(
        Array.from({ length: starts }, () => launch(undefined, undefined, { launchesCodex: true }))
      )
      expect(settled.every((item) => item.status === 'rejected')).toBe(true)
      expect(copies).toEqual({ total: 1, mainThread: 0 })
    }
  )

  it.each([4, 40])(
    'bounds recovery copies across %i pinned starts after worker exits',
    async (starts) => {
      const runCase = async (name: string, failures: number, declineMain: boolean) => {
        const systemHomePath = join(testHome, '.codex')
        const runtimeHomePath = join(testHome, `worker-fails-${starts}-${name}`)
        mkdirSync(systemHomePath, { recursive: true })
        mkdirSync(runtimeHomePath, { recursive: true })

        writeFileSync(join(systemHomePath, 'config.toml'), 'model = "fallback"\n')
        writeFileSync(join(runtimeHomePath, 'config.toml'), 'model = "old"\n')
        writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo keep-user'))

        const copies = countCopies({ declineMain })
        failWorkerPasses = failures
        const pinnedDeps = {
          getRuntimeHome: () => ({ prepareAccountHistoryForPinnedHome: async () => {} }),
          getSettings: () => hooksOffSettings(),
          ensureSocketGuard: () => {}
        }

        await Promise.all(
          Array.from({ length: starts }, () =>
            prepareCodexPinnedLaunchHome(pinnedDeps, runtimeHomePath, systemHomePath)
          )
        )
        vi.restoreAllMocks()
        return copies
      }

      expect(await runCase('1-exit', 1, false)).toEqual({ total: 1, mainThread: 0 })
      expect(await runCase('2-exits', 2, false)).toEqual({ total: 1, mainThread: 1 })
      expect(await runCase('2-exits-declined', 2, true)).toEqual({ total: 2, mainThread: 1 })
    }
  )

  it.each([4, 40])('runs 0 settings copies across %i unchanged named starts', async (starts) => {
    const systemHomePath = join(testHome, '.codex')
    const accountsRoot = join(testHome, `accounts-${starts}`)
    const runtimeHomePath = join(accountsRoot, 'acct-1', 'home')
    mkdirSync(systemHomePath, { recursive: true })
    mkdirSync(runtimeHomePath, { recursive: true })
    writeFileSync(join(runtimeHomePath, '.orca-managed-home'), 'acct-1\n')
    writeFileSync(
      join(runtimeHomePath, 'auth.json'),
      JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: {
          id_token: ['{}', JSON.stringify({ email: 'acct-1@test.local' }), 'x']
            .map((part) => Buffer.from(part).toString('base64url'))
            .join('.'),
          access_token: 'a',
          refresh_token: 'r',
          account_id: 'provider-1'
        }
      })
    )
    writeFileSync(join(systemHomePath, 'config.toml'), 'model = "named-v1"\n')
    writeFileSync(join(systemHomePath, 'hooks.json'), codexStopHook('echo named-user'))

    const copies = countCopies()
    const guard = {
      account: {
        id: 'acct-1',
        email: 'acct-1@test.local',
        providerAccountId: 'provider-1',
        managedHomePath: runtimeHomePath,
        managedHomeRuntime: 'host' as const,
        createdAt: 0,
        updatedAt: 0,
        lastAuthenticatedAt: 0
      },
      managedAccountsRoot: accountsRoot,
      systemHome: systemHomePath,
      ownershipOnly: true as const
    }
    const targetAccount: TargetAccount = { accountId: 'acct-1', current: () => true }
    const settings = hooksOffSettings()
    const launchNamed = createCodexRuntimeHomeLaunchPreparation({
      getSettings: () => settings,
      getRuntimeHome: () => ({
        async prepareForCodexLaunchAsync() {
          throw new Error('unexpected selected launch')
        },
        async prepareNamedCodexLaunch(_targetAccount, _env, options) {
          options?.deferConfigSync?.({ runtimeHomePath, systemHomePath })
          options?.onVerified?.(async () => {}, guard)
          return runtimeHomePath
        }
      })
    })

    // Two launches settle the fixed point.
    await launchNamed(undefined, undefined, { launchesCodex: true }, targetAccount)
    await launchNamed(undefined, undefined, { launchesCodex: true }, targetAccount)
    copies.total = 0
    copies.mainThread = 0

    await Promise.all(
      Array.from({ length: starts }, () =>
        launchNamed(undefined, undefined, { launchesCodex: true }, targetAccount)
      )
    )
    expect(copies).toEqual({ total: 0, mainThread: 0 })
  })
})
