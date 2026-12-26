import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join, resolve, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentHookConsentGlobalSettings } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { eventSchemas } from '../../../shared/telemetry/telemetry-event-registry'
import { cursorHookService } from '../../cursor/hook-service'
import * as hashes from '../../codex/trust/hooks/codex-hook-hash-lookup'
import {
  _internals as codexReconcileInternals,
  reconcileCodexHooksForLaunch,
  startCodexHooks
} from '../../codex/hooks/reconciliation/codex-hook-reconcile'
import { recordManagedHookInstallFailure } from './install-telemetry'
import { installManagedAgentHooks } from './managed-agent-hook-controls'
import { clearManagedAgentHookOutcomes } from './managed-agent-hook-status-report'
import * as refusedSaveRetry from './refused-hook-save-retry'

const hoisted = vi.hoisted(() => ({
  home: '',
  realHome: '',
  failRenameFor: null as ((target: string) => boolean) | null,
  renameCalls: [] as string[],
  tracked: [] as { name: string; props: Record<string, unknown> }[]
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  hoisted.realHome = actual.homedir()
  return {
    ...actual,
    homedir: () => hoisted.home || actual.homedir()
  }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    renameSync: (source: NodeFs.PathLike, target: NodeFs.PathLike) => {
      const targetStr = String(target)
      hoisted.renameCalls.push(targetStr)
      if (hoisted.failRenameFor?.(targetStr)) {
        const error = Object.assign(
          new Error(`EPERM: operation not permitted, rename '${targetStr}'`),
          {
            code: 'EPERM',
            syscall: 'rename',
            path: String(source),
            dest: targetStr
          }
        )
        throw error
      }
      return actual.renameSync(source, target)
    }
  }
})

vi.mock('../../telemetry/client', () => ({
  track: (name: string, props: Record<string, unknown>) => {
    hoisted.tracked.push({ name, props })
    return true
  }
}))

const ADMITTED: AgentHookConsentGlobalSettings = {
  agentHookAdmission: { version: 3, phase: 'settled' }
}

function assertIsolatedTestHome(dir: string): void {
  const resolvedTmp = resolve(tmpdir())
  const resolvedDir = resolve(dir)
  if (
    !dir ||
    !resolvedDir.startsWith(`${resolvedTmp}${sep}`) ||
    resolvedDir === resolve(hoisted.realHome)
  ) {
    throw new Error(`Refusing to run on non-temp home path: ${dir}`)
  }
}

describe('refused Windows hook save retries', () => {
  let testHome = ''
  let settings: AgentHookConsentGlobalSettings & { agentCmdOverrides: Record<string, string> }
  let originalPlatform: PropertyDescriptor | undefined

  beforeEach(() => {
    vi.useFakeTimers()
    clearManagedAgentHookOutcomes()
    hashes._internals.resetForTesting()
    codexReconcileInternals.resetForTesting()
    refusedSaveRetry.cancel(undefined, false)
    hoisted.failRenameFor = null
    hoisted.renameCalls = []
    hoisted.tracked = []

    testHome = mkdtempSync(join(tmpdir(), 'orca-win-hook-retry-'))
    assertIsolatedTestHome(testHome)
    hoisted.home = testHome
    vi.stubEnv('HOME', testHome)
    vi.stubEnv('USERPROFILE', testHome)
    vi.stubEnv('CODEX_HOME', join(testHome, '.codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(testHome, '.claude'))
    vi.stubEnv('XDG_CONFIG_HOME', join(testHome, '.config'))
    vi.stubEnv('APPDATA', join(testHome, 'AppData', 'Roaming'))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(testHome, 'orca-user-data'))
    vi.stubEnv('ORCA_USER_DATA_DIR', join(testHome, 'orca-user-data'))

    originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })

    const binDir = join(testHome, 'bin')
    mkdirSync(binDir, { recursive: true })
    const cursorBin = join(binDir, 'cursor.cmd')
    writeFileSync(cursorBin, '@echo off\r\n', 'utf8')
    settings = { ...ADMITTED, agentCmdOverrides: { cursor: cursorBin } }
  })

  afterEach(() => {
    refusedSaveRetry.cancel(undefined, false)
    hashes._internals.resetForTesting()
    codexReconcileInternals.resetForTesting()
    hoisted.failRenameFor = null
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    assertIsolatedTestHome(testHome)
    const cursorConfig = join(testHome, '.cursor', 'hooks.json')
    if (existsSync(cursorConfig)) {
      chmodSync(cursorConfig, 0o644)
    }
    rmSync(testHome, { recursive: true, force: true })
    testHome = ''
    hoisted.home = ''
  })

  it('re-reads and keeps a user edit on retry without Atomics.wait and emits one retried event and one failure event', async () => {
    const configPath = join(testHome, '.cursor', 'hooks.json')
    mkdirSync(join(testHome, '.cursor'), { recursive: true })
    writeFileSync(
      configPath,
      JSON.stringify({ version: 1, hooks: { custom: [{ command: 'echo before' }] } }, null, 2)
    )
    const waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    hoisted.failRenameFor = (target) => target === configPath

    const [initial] = await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: () => true
    })
    expect(initial.state).toBe('error')
    expect(initial.errorCode).toBe('EPERM')
    expect(waitSpy).toHaveBeenCalled()
    expect(hoisted.tracked).toEqual([
      {
        name: 'agent_hook_install_failed',
        props: { agent: 'cursor', error_message: 'EPERM', target: 'settings', step: 'replace' }
      }
    ])

    waitSpy.mockClear()
    writeFileSync(
      configPath,
      JSON.stringify(
        { version: 1, theme: 'user-edit', hooks: { custom: [{ command: 'echo keep-me' }] } },
        null,
        2
      )
    )

    // First retry (10s) still refused: no Atomics.wait and no duplicate failure event.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(waitSpy).not.toHaveBeenCalled()
    expect(hoisted.tracked.filter((e) => e.name === 'agent_hook_install_failed')).toHaveLength(1)
    expect(hoisted.tracked.filter((e) => e.name === 'agent_hook_save_retried')).toHaveLength(0)

    // Second retry (60s) succeeds: keeps user edit and saves hooks.
    hoisted.failRenameFor = null
    await vi.advanceTimersByTimeAsync(60_000)

    const saved = JSON.parse(readFileSync(configPath, 'utf8'))
    expect(saved.theme).toBe('user-edit')
    expect(saved.hooks.custom).toEqual([{ command: 'echo keep-me' }])
    expect(cursorHookService.getStatus().state).toBe('installed')
    expect(waitSpy).not.toHaveBeenCalled()

    const failedEvents = hoisted.tracked.filter((e) => e.name === 'agent_hook_install_failed')
    const retriedEvents = hoisted.tracked.filter((e) => e.name === 'agent_hook_save_retried')
    expect(failedEvents).toHaveLength(1)
    expect(retriedEvents).toEqual([
      {
        name: 'agent_hook_save_retried',
        props: { agent: 'cursor', step: 'replace', outcome: 'saved', tries: 2 }
      }
    ])
    expect(eventSchemas.agent_hook_install_failed.safeParse(failedEvents[0].props).success).toBe(
      true
    )
    expect(eventSchemas.agent_hook_save_retried.safeParse(retriedEvents[0].props).success).toBe(
      true
    )
  })

  it('writes nothing and stops when hooks are turned off before the retry', async () => {
    const configPath = join(testHome, '.cursor', 'hooks.json')
    mkdirSync(join(testHome, '.cursor'), { recursive: true })
    const initialContent = '{"version":1,"hooks":{"custom":[{"command":"echo mine"}]}}\n'
    writeFileSync(configPath, initialContent)
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    hoisted.failRenameFor = (target) => target === configPath

    let enabled = true
    await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: () => enabled
    })

    hoisted.failRenameFor = null
    hoisted.renameCalls = []
    enabled = false
    await vi.advanceTimersByTimeAsync(10_000)

    expect(readFileSync(configPath, 'utf8')).toBe(initialContent)
    expect(hoisted.renameCalls).toEqual([])
    expect(hoisted.tracked.filter((e) => e.name === 'agent_hook_save_retried')).toEqual([
      {
        name: 'agent_hook_save_retried',
        props: { agent: 'cursor', step: 'replace', outcome: 'stopped', tries: 0 }
      }
    ])
  })

  it('reports read_only and does not retry after a refusal on a read-only file, while still trying read-only files first', async () => {
    const configPath = join(testHome, '.cursor', 'hooks.json')
    mkdirSync(join(testHome, '.cursor'), { recursive: true })
    const initialContent = '{"version":1,"hooks":{}}\n'
    writeFileSync(configPath, initialContent)
    chmodSync(configPath, 0o444)
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    hoisted.failRenameFor = (target) => target === configPath

    await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: () => true
    })

    expect(hoisted.tracked).toEqual([
      {
        name: 'agent_hook_install_failed',
        props: { agent: 'cursor', error_message: 'EPERM', target: 'settings', step: 'read_only' }
      }
    ])
    expect(statSync(configPath).mode & 0o200).toBe(0)

    hoisted.failRenameFor = null
    hoisted.renameCalls = []
    await vi.advanceTimersByTimeAsync(400_000)
    expect(hoisted.renameCalls).toEqual([])
    expect(readFileSync(configPath, 'utf8')).toBe(initialContent)
    expect(hoisted.tracked.filter((e) => e.name === 'agent_hook_save_retried')).toEqual([])

    // Without a refusal, a read-only file is not rejected before trying.
    const [saved] = await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: () => true
    })
    expect(saved.state).toBe('installed')
  })

  it('emits one refused retried event after 3 tries and keeps the first-failure event at one', async () => {
    const configPath = join(testHome, '.cursor', 'hooks.json')
    mkdirSync(join(testHome, '.cursor'), { recursive: true })
    writeFileSync(configPath, '{"version":1,"hooks":{}}\n')
    const waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    hoisted.failRenameFor = (target) => target === configPath

    await installManagedAgentHooks(settings, {
      agents: ['cursor'],
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: () => true
    })
    waitSpy.mockClear()

    await vi.advanceTimersByTimeAsync(10_000 + 60_000 + 300_000)

    expect(waitSpy).not.toHaveBeenCalled()
    expect(hoisted.tracked.filter((e) => e.name === 'agent_hook_install_failed')).toHaveLength(1)
    expect(hoisted.tracked.filter((e) => e.name === 'agent_hook_save_retried')).toEqual([
      {
        name: 'agent_hook_save_retried',
        props: { agent: 'cursor', step: 'replace', outcome: 'refused', tries: 3 }
      }
    ])
  })

  it('restores Codex convertRequested after a refused conversion so the next launch converts the old entry', async () => {
    vi.useRealTimers()
    const codexDir = join(testHome, '.codex')
    mkdirSync(codexDir, { recursive: true })
    const hooksPath = join(codexDir, 'hooks.json')
    const retired = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: '/bin/sh "/old/agent-hooks/codex-hook.sh"' }] }
        ]
      }
    })
    writeFileSync(hooksPath, retired)
    vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
    vi.spyOn(hashes, 'resolveCodexHookAnswer').mockResolvedValue({
      kind: 'hashes',
      codexVersion: '0.177.3',
      hashes: {
        session_start: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
        stop: 'sha256:2222222222222222222222222222222222222222222222222222222222222222'
      }
    })
    vi.spyOn(hashes, 'resolveAppCodexPath').mockResolvedValue(join(testHome, 'bin', 'codex.cmd'))

    hoisted.failRenameFor = (target) => target === hooksPath
    startCodexHooks({
      pathReady: Promise.resolve(),
      isEnabled: () => true,
      resolveLaunchHome: () => null
    })
    await codexReconcileInternals.settledForTesting()
    expect(readFileSync(hooksPath, 'utf8')).toBe(retired)

    hoisted.failRenameFor = null
    await reconcileCodexHooksForLaunch()
    await codexReconcileInternals.settledForTesting()
    expect(readFileSync(hooksPath, 'utf8')).not.toContain('/old/agent-hooks/codex-hook.sh')
    expect(readFileSync(hooksPath, 'utf8')).toContain('codex-hook.cmd')
  })
})
