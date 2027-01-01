import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 as pathWin32 } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { CodexHookService } from './codex-hook-service-implementation'
import type * as WslPlanModule from './codex-wsl-hook-install-plan'

const settledCallbacks = vi.hoisted(
  (): ((settlement: WslPlanModule.WslCanonicalPathSettlement) => void)[] => []
)

vi.mock('../../trust/grants/codex-hook-trust-grant', () => ({
  grantManagedCodexHookTrust: async () => ({ lane: 'fallback' })
}))

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async () => null
}))

vi.mock('./codex-wsl-hook-install-plan', async (importOriginal) => {
  const actual = await importOriginal<typeof WslPlanModule>()
  return {
    ...actual,
    createCodexWslRuntimeHookInstallPlan: (
      runtimeHomePath: string | null | undefined,
      target?: WslPlanModule.CodexWslRuntimeHookTarget,
      canonicalize?: Parameters<typeof actual.createCodexWslRuntimeHookInstallPlan>[2],
      onCanonicalPathSettled?: (settlement: WslPlanModule.WslCanonicalPathSettlement) => void
    ) => {
      if (onCanonicalPathSettled) {
        settledCallbacks.push(onCanonicalPathSettled)
      }
      const plan = actual.createCodexWslRuntimeHookInstallPlan(
        runtimeHomePath,
        target,
        canonicalize ?? (() => '/home/dev/.codex')
      )
      if (!plan || !runtimeHomePath) {
        return plan
      }
      return {
        ...plan,
        configPath: join(runtimeHomePath, 'hooks.json'),
        tomlPath: join(runtimeHomePath, 'config.toml'),
        scriptPath: join(runtimeHomePath, '.orca', 'agent-hooks', 'codex-hook.sh')
      }
    }
  }
})

describe('WSL Codex launch hook preparation', () => {
  let tmpDir: string

  beforeEach(() => {
    settledCallbacks.length = 0
    tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-codex-launch-')))
    vi.stubEnv('ORCA_USER_DATA_PATH', join(tmpDir, 'user-data'))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('leaves shared WSL hooks and trust untouched when hooks are off and supersedes pending reconciliation', async () => {
    const runtimeHome = join(tmpDir, 'wsl-home')
    mkdirSync(runtimeHome, { recursive: true })
    const configPath = join(runtimeHome, 'hooks.json')
    const tomlPath = join(runtimeHome, 'config.toml')

    writeFileSync(
      configPath,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }]
        }
      }),
      'utf-8'
    )
    writeFileSync(
      tomlPath,
      [
        '[hooks.state."/home/dev/.codex/hooks.json:pre_tool_use:0:0"]',
        'enabled = true',
        'trusted_hash = "sha256:user-own-hash"',
        ''
      ].join('\n'),
      'utf-8'
    )

    const service = new CodexHookService()
    const target = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    const installed = await service.prepareRuntimeHomeForLaunch(
      runtimeHome,
      target,
      () => true,
      false
    )
    expect(installed.state).toBe('installed')
    expect(settledCallbacks).toHaveLength(1)

    const hooksBefore = readFileSync(configPath, 'utf-8')
    const tomlBefore = readFileSync(tomlPath, 'utf-8')
    expect(hooksBefore).toContain('codex-hook.sh')
    expect(tomlBefore).toContain('/home/dev/.codex/hooks.json:session_start:0:0')

    const disabled = await service.prepareRuntimeHomeForLaunch(
      runtimeHome,
      target,
      () => false,
      false
    )
    expect(disabled).toEqual({
      agent: 'codex',
      state: 'skipped',
      configPath: pathWin32.join(runtimeHome, 'hooks.json'),
      managedHooksPresent: false,
      detail: null,
      skipReason: 'hooks_disabled'
    })
    expect(readFileSync(configPath, 'utf-8')).toBe(hooksBefore)
    expect(readFileSync(tomlPath, 'utf-8')).toBe(tomlBefore)

    settledCallbacks[0]?.({ status: 'resolved', canonicalPath: '/mnt/custom/home/dev/.codex' })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(readFileSync(configPath, 'utf-8')).toBe(hooksBefore)
    expect(readFileSync(tomlPath, 'utf-8')).toBe(tomlBefore)
  })

  it('never falls through to the host managed home when a WSL runtime home is null', async () => {
    const service = new CodexHookService()
    const target = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    const hostManagedHome = resolveOrcaManagedCodexHomePath()
    expect(existsSync(hostManagedHome)).toBe(false)

    const enabled = await service.prepareRuntimeHomeForLaunch(null, target, () => true, false)
    expect(enabled).toEqual({
      agent: 'codex',
      state: 'not_installed',
      configPath: '',
      managedHooksPresent: false,
      detail: 'The WSL distro is not running; Orca installs these hooks once it runs.'
    })

    const disabled = await service.prepareRuntimeHomeForLaunch(null, target, () => false, false)
    expect(disabled).toEqual({
      agent: 'codex',
      state: 'skipped',
      configPath: '',
      managedHooksPresent: false,
      detail: null,
      skipReason: 'hooks_disabled'
    })

    expect(existsSync(hostManagedHome)).toBe(false)
  })
})
