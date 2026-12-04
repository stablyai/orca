import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { grantManagedCodexHookTrust } from '../../trust/grants/codex-hook-trust-grant'
import { installManagedHooksIntoWslRuntime } from './codex-hook-wsl-runtime'

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async () => null
}))
vi.mock('../../trust/grants/codex-hook-trust-grant', () => ({
  grantManagedCodexHookTrust: vi.fn()
}))

it('leaves guest files alone if Codex consent is revoked while its writer is queued', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orca-wsl-hook-wait-'))
  const configPath = join(home, 'hooks.json')
  const tomlPath = join(home, 'config.toml')
  const scriptPath = join(home, 'codex-hook.sh')
  const initial = '{"hooks":{}}'
  writeFileSync(configPath, initial)
  const pending = Promise.withResolvers<void>()
  const predecessor = runExclusivelyForCodexTrustConfig(tomlPath, () => pending.promise)
  let enabled = true
  try {
    const install = installManagedHooksIntoWslRuntime(
      {
        configPath,
        tomlPath,
        scriptPath,
        commandScriptPath: '/home/guest/.codex/.orca/agent-hooks/codex-hook.sh',
        trustConfigPath: '/home/guest/.codex/hooks.json',
        linuxRuntimeHome: '/home/guest/.codex',
        wslDistro: 'test-distro'
      },
      () => enabled
    )
    enabled = false
    pending.resolve()
    expect(await install).toBeNull()
    expect(readFileSync(configPath, 'utf8')).toBe(initial)
  } finally {
    pending.resolve()
    await predecessor
    rmSync(home, { recursive: true, force: true })
  }
})

it('reports written hooks without writing fallback trust after disable', async () => {
  const home = mkdtempSync(join(tmpdir(), 'orca-wsl-hook-grant-'))
  const configPath = join(home, 'hooks.json')
  const tomlPath = join(home, 'config.toml')
  const initialToml = 'model = "fixture"\n'
  vi.stubEnv('ORCA_USER_DATA_PATH', home)
  let enabled = true
  vi.mocked(grantManagedCodexHookTrust).mockImplementationOnce(async () => {
    enabled = false
    return { lane: 'fallback', reason: 'unsupported' }
  })
  try {
    writeFileSync(configPath, '{"hooks":{}}')
    writeFileSync(tomlPath, initialToml)
    const result = await installManagedHooksIntoWslRuntime(
      {
        configPath,
        tomlPath,
        scriptPath: join(home, 'codex-hook.sh'),
        commandScriptPath: '/home/guest/.codex/.orca/agent-hooks/codex-hook.sh',
        trustConfigPath: '/home/guest/.codex/hooks.json',
        linuxRuntimeHome: '/home/guest/.codex',
        wslDistro: 'test-distro'
      },
      () => enabled
    )
    expect(result).toMatchObject({ state: 'partial', managedHooksPresent: true })
    expect(readFileSync(configPath, 'utf8')).toContain('codex-hook.sh')
    expect(readFileSync(tomlPath, 'utf8')).toBe(initialToml)
  } finally {
    vi.unstubAllEnvs()
    rmSync(home, { recursive: true, force: true })
  }
})
