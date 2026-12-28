import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getCodexHookTrustSignature } from '../definitions/codex-hook-identity'
import { wrapReadablePosixHookCommand } from '../definitions/codex-hook-definition'
import {
  readCodexTrustGrantLedgerHome,
  writeCodexTrustGrantLedgerHome
} from '../../trust/grants/codex-trust-grant-ledger'
import { readHookTrustEntries } from '../../trust/toml/config-toml-trust'
import {
  clearManagedWslCodexHomes,
  recordManagedWslCodexHome,
  resolvePinnedWslCodexHome
} from '../../configuration/homes/managed-wsl-codex-home-registry'
import { refreshWslRuntimeUserHooks } from './codex-hook-wsl-runtime'
import type { CodexWslRuntimeHookInstallPlan } from './codex-wsl-hook-install-plan'
import { resolveManagedWslCodexShellPreflightTarget } from './managed-wsl-home-shell-preflight'

it('limits WSL fork pins to the guest default or an exact account path in the same distro', () => {
  const guest = '/home/dev/.local/share/orca/codex-accounts/Work/home'
  const host = String.raw`\\wsl.localhost\Ubuntu\home\dev\.local\share\orca\codex-accounts\Work\home`
  const account = {
    id: 'work',
    email: 'work@example.invalid',
    managedHomePath: host,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  const resolve = (pin: string | null, distro = 'Ubuntu') =>
    resolvePinnedWslCodexHome(pin, distro, '/home/dev', [account])
  expect(resolve(guest)).toBe(host)
  expect(resolve(guest, 'Debian')).toBeNull()
  expect(resolve(guest.toLowerCase())).toBeNull()
  expect(resolve('/home/dev/unmanaged')).toBeNull()
  expect(resolvePinnedWslCodexHome(guest, 'Ubuntu', '/home/dev', [])).toBeNull()
  expect(resolve(null)).toBe(String.raw`\\wsl.localhost\Ubuntu\home\dev\.codex`)
})

it('rejects a retained WSL shell’s Codex preflight outside the launched account and distro', () => {
  const guest = '/home/dev/.local/share/orca/codex-accounts/Work/home'
  const host = String.raw`\\wsl.localhost\Ubuntu\home\dev\.local\share\orca\codex-accounts\Work\home`
  const resolve = (home: string, distro: string) =>
    resolveManagedWslCodexShellPreflightTarget({
      CODEX_HOME: home,
      ORCA_CODEX_HOME: home,
      WSL_DISTRO_NAME: distro
    })
  expect(resolve(guest, 'Ubuntu')).toBeNull()
  recordManagedWslCodexHome('Ubuntu', host)
  try {
    expect(resolve(guest, 'ubuntu')).toEqual({ runtimeHomePath: host, wslDistro: 'ubuntu' })
    expect(resolve(guest, 'Debian')).toBeNull()
    expect(resolve(guest.toLowerCase(), 'Ubuntu')).toBeNull()
  } finally {
    clearManagedWslCodexHomes()
  }
  expect(resolve(guest, 'Ubuntu')).toBeNull()
})

describe('refreshWslRuntimeUserHooks', () => {
  let tmpDir: string
  let previousUserDataPath: string | undefined

  beforeEach(() => {
    tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-wsl-codex-trust-order-')))
    previousUserDataPath = process.env.ORCA_USER_DATA_PATH
    process.env.ORCA_USER_DATA_PATH = join(tmpDir, 'user-data')
  })

  afterEach(() => {
    if (previousUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = previousUserDataPath
    }
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('removes ledger-backed stale WSL hook approvals before clearing the trust grant ledger', () => {
    const runtimeHome = join(tmpDir, 'wsl-home')
    mkdirSync(runtimeHome, { recursive: true })
    const configPath = join(runtimeHome, 'hooks.json')
    const tomlPath = join(runtimeHome, 'config.toml')

    const currentSourcePath = '/home/dev/.codex/hooks.json'
    const currentScriptPath = '/home/dev/.codex/.orca/agent-hooks/codex-hook.sh'
    const staleSourcePath = '/mnt/wsl-old/home/dev/.codex/hooks.json'
    const staleScriptPath = '/mnt/wsl-old/home/dev/.codex/.orca/agent-hooks/codex-hook.sh'

    const staleKey = `${staleSourcePath}:stop:0:0`
    const currentKey = `${currentSourcePath}:session_start:0:0`
    const userKey = `${currentSourcePath}:pre_tool_use:0:0`

    writeFileSync(
      configPath,
      JSON.stringify({
        hooks: {
          SessionStart: [
            {
              hooks: [{ type: 'command', command: wrapReadablePosixHookCommand(currentScriptPath) }]
            }
          ],
          PreToolUse: [{ hooks: [{ type: 'command', command: 'echo user-hook' }] }]
        }
      }),
      'utf-8'
    )
    writeFileSync(
      tomlPath,
      [
        `[hooks.state."${staleKey}"]`,
        'enabled = true',
        'trusted_hash = "sha256:codex-rpc-stale-hash"',
        '',
        `[hooks.state."${currentKey}"]`,
        'enabled = true',
        'trusted_hash = "sha256:codex-rpc-current-hash"',
        '',
        `[hooks.state."${userKey}"]`,
        'enabled = true',
        'trusted_hash = "sha256:user-own-hash"',
        ''
      ].join('\n'),
      'utf-8'
    )

    writeCodexTrustGrantLedgerHome(runtimeHome, {
      binary: null,
      entries: {
        [staleKey]: {
          signature: getCodexHookTrustSignature({
            sourcePath: staleSourcePath,
            eventLabel: 'stop',
            groupIndex: 0,
            handlerIndex: 0,
            command: wrapReadablePosixHookCommand(staleScriptPath),
            timeoutSec: 10
          }),
          trustedHash: 'sha256:codex-rpc-stale-hash'
        },
        [currentKey]: {
          signature: getCodexHookTrustSignature({
            sourcePath: currentSourcePath,
            eventLabel: 'session_start',
            groupIndex: 0,
            handlerIndex: 0,
            command: wrapReadablePosixHookCommand(currentScriptPath),
            timeoutSec: 10
          }),
          trustedHash: 'sha256:codex-rpc-current-hash'
        }
      }
    })

    const plan: CodexWslRuntimeHookInstallPlan = {
      configPath,
      tomlPath,
      scriptPath: join(runtimeHome, '.orca', 'agent-hooks', 'codex-hook.sh'),
      commandScriptPath: currentScriptPath,
      trustConfigPath: currentSourcePath,
      wslDistro: 'Ubuntu',
      linuxRuntimeHome: '/home/dev/.codex'
    }

    const status = refreshWslRuntimeUserHooks(plan)

    expect(status).toEqual({
      agent: 'codex',
      state: 'not_installed',
      configPath,
      managedHooksPresent: false,
      detail: null
    })
    expect([...readHookTrustEntries(tomlPath).keys()]).toEqual([
      '/home/dev/.codex/hooks.json:pre_tool_use:0:0'
    ])
    expect(readCodexTrustGrantLedgerHome(runtimeHome)).toBeNull()
  })
})
