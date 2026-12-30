import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type { AgentHookConsentGlobalSettings } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  isWindowsClaudeHookHelperBlocked,
  recordWindowsClaudeHookHelperProblem,
  resetWindowsHookHelperTelemetryForTesting,
  setWindowsClaudeHookHelperBlocked,
  setWindowsClaudeHookHelperTelemetry
} from '../../../claude/hooks/windows-hook-helper-state'
import { runCodexHookPassRequest } from '../../../codex/hooks/installation/codex-hook-pass-worker'
import { codexHookService } from '../../../codex/hooks/installation/hook-service'
import { _internals as reconciliation } from '../../../codex/hooks/reconciliation/codex-hook-reconcile'
import * as hashes from '../../../codex/trust/hooks/codex-hook-hash-lookup'
import { setWindowsDiscovery } from '../../../worker-thread-child-process/windows-discovery'
import {
  applyAgentStatusHooksEnabled,
  installManagedAgentHooks,
  refreshManagedAgentHookScripts
} from '../managed-agent-hook-controls'
import {
  reconcileStartupManagedAgentHooks,
  startDesktopAgentHooks
} from '../managed-agent-hook-startup'
import { clearManagedAgentHookOutcomes } from '../managed-agent-hook-status-report'
import type * as PostProgramModule from './windows-hook-post-program'
import {
  getWindowsHookPostProgramPath,
  placeWindowsHookPostProgram,
  resetWindowsHookPostProgramForTesting
} from './windows-hook-post-program'

let runProcessOverride: (typeof ProcessHost)['runProcess'] | undefined
const mockedHome = vi.hoisted(() => ({ current: '' }))
const placementRequests = vi.hoisted((): Promise<void>[] => [])

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return {
    ...actual,
    homedir: () => mockedHome.current || actual.homedir()
  }
})
vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof ProcessHost>()
  return {
    ...actual,
    runProcess: (options: Parameters<(typeof ProcessHost)['runProcess']>[0]) =>
      runProcessOverride ? runProcessOverride(options) : actual.runProcess(options)
  }
})
vi.mock('./windows-hook-post-program', async (importOriginal) => {
  const actual = await importOriginal<typeof PostProgramModule>()
  return {
    ...actual,
    placeWindowsHookPostProgram: (isEnabled?: () => boolean) => {
      const pending = actual.placeWindowsHookPostProgram(isEnabled)
      placementRequests.push(pending)
      return pending
    }
  }
})
vi.mock('../../../codex/trust/project-trust/codex-project-trust-worker-client', () => ({
  runCodexHookPassOnTrustWorker: (request: Parameters<typeof runCodexHookPassRequest>[0]) =>
    runCodexHookPassRequest(request)
}))

const allSelected: AgentHookConsentGlobalSettings = {
  agentHookAdmission: { version: 3, phase: 'settled' }
}

const FOUND_CODEX_HASHES = {
  kind: 'hashes' as const,
  codexVersion: 'codex-cli 0.129.0',
  hashes: { stop: 'sha256:stop', session_start: 'sha256:start' }
}

const processOut = (
  overrides: Partial<Awaited<ReturnType<(typeof ProcessHost)['runProcess']>>> = {}
): Awaited<ReturnType<(typeof ProcessHost)['runProcess']>> => ({
  code: 0,
  signal: null,
  stdout: '',
  stderr: '',
  stdoutTruncated: false,
  stderrTruncated: false,
  timedOut: false,
  ...overrides
})

async function flushPlacementRequests(): Promise<number> {
  let seen = 0
  while (seen < placementRequests.length) {
    const batch = placementRequests.slice(seen)
    seen = placementRequests.length
    await Promise.all(batch)
  }
  return seen
}

describe('Windows hook post program placement', () => {
  let testHome = ''

  beforeEach(() => {
    clearManagedAgentHookOutcomes()
    hashes._internals.resetForTesting()
    placementRequests.length = 0
    testHome = mkdtempSync(join(tmpdir(), 'orca-win-post-program-'))
    mockedHome.current = testHome
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(testHome, '.claude'))
    vi.stubEnv('KIMI_CODE_HOME', '')
    vi.stubEnv('CODEX_HOME', join(testHome, '.codex'))
    vi.stubEnv('XDG_CONFIG_HOME', join(testHome, '.config'))
    vi.stubEnv('APPDATA', join(testHome, 'AppData', 'Roaming'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(testHome, 'orca-user-data'))
    vi.stubEnv('ORCA_USER_DATA_DIR', join(testHome, 'orca-user-data'))
  })

  afterEach(async () => {
    await flushPlacementRequests()
    placementRequests.length = 0
    hashes._internals.resetForTesting()
    reconciliation.resetForTesting()
    runProcessOverride = undefined
    resetWindowsHookPostProgramForTesting()
    setWindowsClaudeHookHelperBlocked(false)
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

  function codexHomes() {
    const systemHomePath = join(testHome, '.codex')
    const runtimeHomePath = join(testHome, 'managed')
    mkdirSync(systemHomePath)
    mkdirSync(runtimeHomePath)
    writeFileSync(
      join(systemHomePath, 'hooks.json'),
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: '/bin/sh "/old/agent-hooks/codex-hook.sh"' }] }
          ]
        }
      })
    )
    return { systemHomePath, runtimeHomePath }
  }

  function withBundledWindowsPostProgram(bytes: Buffer): {
    targetPath: string
    restore: () => void
  } {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const resourcesDir = join(testHome, 'resources')
    const bundledPath = join(resourcesDir, 'bin', 'orca-agent-hook.exe')
    mkdirSync(dirname(bundledPath), { recursive: true })
    writeFileSync(bundledPath, bytes)
    const prev = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', {
      value: resourcesDir,
      configurable: true,
      writable: true
    })
    resetWindowsHookPostProgramForTesting()
    return {
      targetPath: getWindowsHookPostProgramPath(),
      restore: () => {
        resetWindowsHookPostProgramForTesting()
        if (prev) {
          Object.defineProperty(process, 'resourcesPath', prev)
        } else {
          Reflect.deleteProperty(process, 'resourcesPath')
        }
      }
    }
  }

  const launchManagedAccount = async (home: string) => {
    const settings = { ...allSelected, agentStatusHooksEnabled: true }
    startDesktopAgentHooks({
      store: {
        profileBornThisLoad: false,
        getSettings: () => settings,
        updateSettingsAndFlush: async () => {}
      },
      providerMaintenanceReady: Promise.resolve(),
      isPackaged: false,
      installManagedHooks: false,
      isQuitting: () => false,
      resolveCodexAccountHomes: () => [home],
      resolveCodexLaunchHome: () => home
    })
    await reconciliation.settledForTesting()
    expect(placementRequests).toHaveLength(0)
    await codexHookService.prepareRuntimeHomeForLaunch(home, undefined, () => true, true)
  }

  it('never places the Windows post helper with hooks off, without an agent, or from the refresh pass', async () => {
    const { targetPath, restore } = withBundledWindowsPostProgram(Buffer.from('candidate-v1'))
    mkdirSync(dirname(dirname(targetPath)), { recursive: true })
    let probes = 0
    runProcessOverride = async () => {
      probes += 1
      return processOut({ code: 17 })
    }
    try {
      const kimiCmd = join(testHome, 'win-bin', 'kimi.cmd')
      mkdirSync(dirname(kimiCmd), { recursive: true })
      writeFileSync(kimiCmd, '@echo off\r\n')

      const negativeCases: readonly (readonly [string, () => Promise<unknown>])[] = [
        [
          'refresh pass with hooks off',
          () =>
            refreshManagedAgentHookScripts(
              { resolveWindowsRuntimePath: false },
              { agentStatusHooksEnabled: false }
            )
        ],
        [
          'refresh pass without settings',
          () => refreshManagedAgentHookScripts({ resolveWindowsRuntimePath: false }, null)
        ],
        [
          'startup reconcile with hooks off',
          () =>
            reconcileStartupManagedAgentHooks({
              getSettings: () => ({
                ...getDefaultSettings(testHome),
                agentStatusHooksEnabled: false,
                agentCmdOverrides: { kimi: kimiCmd }
              }),
              isQuitting: () => false,
              shouldHydrateShellPath: false
            })
        ],
        [
          'apply hooks disabled',
          () =>
            applyAgentStatusHooksEnabled(
              false,
              {
                ...allSelected,
                agentStatusHooksEnabled: false,
                agentCmdOverrides: { kimi: kimiCmd }
              },
              { agents: ['kimi'] }
            )
        ],
        [
          'install with missing CLI',
          () =>
            installManagedAgentHooks(
              {
                ...allSelected,
                agentStatusHooksEnabled: true,
                agentCmdOverrides: { kimi: join(testHome, 'missing', 'kimi.cmd') }
              },
              { agents: ['kimi'] }
            )
        ]
      ]

      for (const [label, runCase] of negativeCases) {
        resetWindowsHookPostProgramForTesting()
        placementRequests.length = 0
        await runCase()
        const requests = await flushPlacementRequests()
        expect(requests, label).toBe(0)
        expect(probes, label).toBe(0)
        expect(existsSync(targetPath), label).toBe(false)
      }
    } finally {
      restore()
    }
  })

  it('places the Windows post helper once an eligible script agent installs with hooks on', async () => {
    const candidate = Buffer.from('candidate-v1')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    mkdirSync(dirname(dirname(targetPath)), { recursive: true })
    let probes = 0
    runProcessOverride = async () => {
      probes += 1
      return processOut({ code: 17 })
    }
    try {
      const kimiCmd = join(testHome, 'win-bin', 'kimi.cmd')
      mkdirSync(dirname(kimiCmd), { recursive: true })
      writeFileSync(kimiCmd, '@echo off\r\n')

      const [status] = await installManagedAgentHooks(
        { ...allSelected, agentStatusHooksEnabled: true, agentCmdOverrides: { kimi: kimiCmd } },
        { agents: ['kimi'] }
      )
      expect(status.state).toBe('installed')
      expect(await flushPlacementRequests()).toBe(1)
      expect(probes).toBe(1)
      expect(readFileSync(targetPath).equals(candidate)).toBe(true)
    } finally {
      restore()
    }
  })

  it('never places a candidate answering anything other than 17 into post\\ and removes rejected copies', async () => {
    const candidate = Buffer.from('bad-candidate')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const hooksDir = dirname(dirname(targetPath))
    const rejections: (typeof ProcessHost)['runProcess'][] = [
      async () => processOut({ code: 0, stdout: '{}' }),
      async () => processOut({ code: 1 }),
      async () => processOut({ code: null, signal: 'SIGTERM', timedOut: true }),
      async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' })
      }
    ]
    try {
      for (const rejectRun of rejections) {
        resetWindowsHookPostProgramForTesting()
        runProcessOverride = rejectRun
        await placeWindowsHookPostProgram()
        const leftovers = existsSync(hooksDir)
          ? readdirSync(hooksDir).filter((name) => name.startsWith('.post-'))
          : []
        expect(existsSync(targetPath)).toBe(false)
        expect(leftovers).toEqual([])
        expect(isWindowsClaudeHookHelperBlocked()).toBe(false)
      }
      for (const [bytes, rejectRun] of [
        [Buffer.from('older-copy'), rejections[0]],
        [candidate, rejections[3]]
      ] as const) {
        mkdirSync(dirname(targetPath), { recursive: true })
        writeFileSync(targetPath, bytes)
        resetWindowsHookPostProgramForTesting()
        runProcessOverride = rejectRun
        await placeWindowsHookPostProgram()
        expect(existsSync(targetPath)).toBe(false)
        expect(isWindowsClaudeHookHelperBlocked()).toBe(false)
      }
    } finally {
      restore()
    }
  })

  it('runs the probe through the Windows worker, rejects runs over 3 s even on exit 17, and separates telemetry', async () => {
    const { targetPath, restore } = withBundledWindowsPostProgram(Buffer.from('slow-candidate'))
    const events: { program: string; reason: string }[] = []
    let now = 1_000
    let directCalls = 0
    let workerCalls = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    runProcessOverride = async () => {
      directCalls += 1
      return processOut({ code: 17 })
    }
    const unused = () => {
      throw new Error('unused')
    }
    setWindowsDiscovery({
      abandoned: () => false,
      runVersion: async () => {
        workerCalls += 1
        now += 3_300
        return processOut({ code: 17, timedOut: false })
      },
      spawnShell: unused,
      query: unused
    })
    resetWindowsHookHelperTelemetryForTesting()
    setWindowsClaudeHookHelperTelemetry((reason, program) => events.push({ program, reason }))
    try {
      await placeWindowsHookPostProgram()
      expect({
        workerCalls,
        directCalls,
        exists: existsSync(targetPath),
        blocked: isWindowsClaudeHookHelperBlocked()
      }).toEqual({ workerCalls: 1, directCalls: 0, exists: false, blocked: false })

      recordWindowsClaudeHookHelperProblem('denied')
      expect(isWindowsClaudeHookHelperBlocked()).toBe(true)
      expect(events).toEqual([
        { program: 'post', reason: 'timeout' },
        { program: 'claude', reason: 'denied' }
      ])
    } finally {
      setWindowsDiscovery(undefined)
      setWindowsClaudeHookHelperTelemetry(() => {})
      resetWindowsHookHelperTelemetryForTesting()
      restore()
    }
  })

  it('never deletes post\\ when another instance replaces or publishes it during a failed check', async () => {
    const candidate = Buffer.from('candidate-a')
    const replacement = Buffer.from('instance-b-good')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    try {
      // Failed recheck of matching bytes must leave newer bytes published meanwhile.
      mkdirSync(dirname(targetPath), { recursive: true })
      writeFileSync(targetPath, candidate)
      runProcessOverride = async () => {
        writeFileSync(targetPath, replacement)
        return processOut({ code: 0 })
      }
      await placeWindowsHookPostProgram()
      expect(readFileSync(targetPath).equals(replacement)).toBe(true)

      // Failed staged check when target started absent must leave a new helper published meanwhile.
      rmSync(targetPath)
      resetWindowsHookPostProgramForTesting()
      runProcessOverride = async () => {
        mkdirSync(dirname(targetPath), { recursive: true })
        writeFileSync(targetPath, replacement)
        return processOut({ code: 1 })
      }
      await placeWindowsHookPostProgram()
      expect(readFileSync(targetPath).equals(replacement)).toBe(true)
    } finally {
      restore()
    }
  })

  it('skips publishing if hooks turn off before rename, retries later in the same session, and sweeps old .post-UUID folders only', async () => {
    const candidate = Buffer.from('candidate-v2')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const hooksDir = dirname(dirname(targetPath))
    const staleDir = join(hooksDir, '.post-11111111-1111-4111-8111-111111111111')
    const unrelatedDir = join(hooksDir, '.post-unrelated')
    const freshDir = join(hooksDir, '.post-22222222-2222-4222-8222-222222222222')
    for (const dir of [staleDir, unrelatedDir, freshDir]) {
      mkdirSync(dir, { recursive: true })
    }
    const staleMtime = new Date(1_000_000_000_000)
    utimesSync(staleDir, staleMtime, staleMtime)
    utimesSync(unrelatedDir, staleMtime, staleMtime)

    let enabled = true
    let probes = 0
    runProcessOverride = async () => {
      if (++probes === 1) {
        enabled = false
      }
      return processOut({ code: 17 })
    }
    try {
      // Turning off after staging write completes skips starting the probe and allows retry.
      let checks = 0
      await placeWindowsHookPostProgram(() => ++checks < 4)
      expect(probes).toBe(0)
      expect(existsSync(staleDir)).toBe(false)
      expect(existsSync(unrelatedDir) && existsSync(freshDir)).toBe(true)
      expect(existsSync(targetPath)).toBe(false)

      await placeWindowsHookPostProgram(() => enabled)
      expect(existsSync(targetPath)).toBe(false)

      // Turning hooks back on in the same session starts placement again without a reset.
      enabled = true
      await placeWindowsHookPostProgram(() => enabled)
      expect(probes).toBe(2)
      expect(readFileSync(targetPath).equals(candidate)).toBe(true)
    } finally {
      restore()
    }
  })

  it('never places for a stopped WSL distro or missing Codex with a managed account', async () => {
    const candidate = Buffer.from('codex-managed-candidate')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const { runtimeHomePath } = codexHomes()
    let probes = 0
    runProcessOverride = async () => {
      probes += 1
      return processOut({ code: 17 })
    }
    try {
      // Stopped WSL distro (null home) must never trigger host placement.
      resetWindowsHookPostProgramForTesting()
      placementRequests.length = 0
      await codexHookService.prepareRuntimeHomeForLaunch(
        null,
        { runtime: 'wsl', wslDistro: 'Ubuntu' },
        () => true,
        false
      )
      expect(await flushPlacementRequests()).toBe(0)
      expect(probes).toBe(0)
      expect(existsSync(targetPath)).toBe(false)

      // Missing Codex with a managed account must never trigger placement once lookup settles.
      resetWindowsHookPostProgramForTesting()
      placementRequests.length = 0
      const answerChecked = Promise.withResolvers<void>()
      const realReadKnown = hashes.readKnownCodexHookAnswerAsync
      vi.spyOn(hashes, 'readKnownCodexHookAnswerAsync').mockImplementation((...args) =>
        realReadKnown(...args).finally(() => answerChecked.resolve())
      )
      vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue({
        kind: 'pending',
        failure: 'codex missing',
        codexMissing: true
      })
      vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockResolvedValue(
        hashes.CODEX_ANSWER_AWAITED
      )
      vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(testHome, 'bin', 'codex'))
      await launchManagedAccount(runtimeHomePath)
      await answerChecked.promise
      // Let findCodexAnswer's continuation invoke placeIfFound before draining any placement.
      await Promise.resolve()
      await Promise.resolve()
      expect(await flushPlacementRequests()).toBe(0)
      expect(probes).toBe(0)
      expect(existsSync(targetPath)).toBe(false)
    } finally {
      restore()
    }
  })

  it('places the Windows post helper for a found Codex with a managed account', async () => {
    const candidate = Buffer.from('codex-managed-candidate')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const { runtimeHomePath } = codexHomes()
    let probes = 0
    const probed = Promise.withResolvers<void>()
    runProcessOverride = async () => {
      probes += 1
      probed.resolve()
      return processOut({ code: 17 })
    }
    try {
      vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue(FOUND_CODEX_HASHES)
      vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockResolvedValue(
        hashes.CODEX_ANSWER_AWAITED
      )
      vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(testHome, 'bin', 'codex'))
      await launchManagedAccount(runtimeHomePath)
      await probed.promise
      expect(await flushPlacementRequests()).toBe(1)
      expect(probes).toBe(1)
      expect(readFileSync(targetPath).equals(candidate)).toBe(true)
    } finally {
      restore()
    }
  })

  it('does not wait for a slow Codex answer before returning managed-account launch', async () => {
    const candidate = Buffer.from('slow-answer-candidate')
    const { targetPath, restore } = withBundledWindowsPostProgram(candidate)
    const { runtimeHomePath } = codexHomes()
    const pathGate = Promise.withResolvers<string>()
    const answerGate =
      Promise.withResolvers<Awaited<ReturnType<typeof hashes.resolveCodexHookAnswer>>>()
    const probed = Promise.withResolvers<void>()
    runProcessOverride = async () => {
      probed.resolve()
      return processOut({ code: 17 })
    }
    vi.spyOn(hashes, 'resolveAppCodexPath').mockReturnValue(pathGate.promise)
    vi.spyOn(hashes, 'resolveCodexHookAnswer').mockReturnValue(answerGate.promise)
    vi.spyOn(hashes, 'resolveCodexHookAnswerForLaunch').mockResolvedValue(
      hashes.CODEX_ANSWER_AWAITED
    )
    try {
      // Launch settles while both path lookup and Codex answer are still pending.
      await launchManagedAccount(runtimeHomePath)
      expect(placementRequests).toHaveLength(0)
      expect(existsSync(targetPath)).toBe(false)
      pathGate.resolve(join(testHome, 'bin', 'codex'))
      answerGate.resolve(FOUND_CODEX_HASHES)
      await probed.promise
      expect(await flushPlacementRequests()).toBe(1)
      expect(readFileSync(targetPath).equals(candidate)).toBe(true)
    } finally {
      pathGate.resolve(join(testHome, 'bin', 'codex'))
      answerGate.resolve(hashes.CODEX_ANSWER_AWAITED)
      restore()
    }
  })
})
