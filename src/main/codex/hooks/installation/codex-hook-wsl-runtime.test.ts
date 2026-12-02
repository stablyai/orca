import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runExclusivelyForCodexTrustConfig } from '../../trust/toml/codex-trust-config-mutation-queue'
import { installManagedHooksIntoWslRuntime } from './codex-hook-wsl-runtime'

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async () => null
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
