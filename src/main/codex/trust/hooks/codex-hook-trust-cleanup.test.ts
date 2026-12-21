import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CodexHookTrustState, CodexTrustEntry } from '../toml/config-toml-trust'
import type { CodexTrustGrantLedgerHome } from '../grants/codex-trust-grant-ledger'
import {
  computeCodexTrustKey,
  computeCodexTrustedHash,
  normalizeCodexHookTrustLookupKey,
  normalizeCodexTrustProjectPath
} from '../identity/codex-trust-identity'
import { getCodexHookTrustSignature } from '../../hooks/definitions/codex-hook-identity'
import {
  getCodexManagedHookStatusMessage,
  wrapLegacyReadablePosixHookCommand,
  wrapReadablePosixHookCommand
} from '../../hooks/definitions/codex-hook-definition'
import { getPreviousCodexHookCommands } from '../../hooks/definitions/codex-hook-command-form'
import type { CodexWslRuntimeHookInstallPlan } from '../../hooks/installation/codex-wsl-hook-install-plan'

const inMemoryStores = vi.hoisted(() => ({
  trustByToml: new Map<string, Map<string, CodexHookTrustState>>(),
  ledgerByHome: new Map<string, CodexTrustGrantLedgerHome>()
}))

vi.mock('../toml/config-toml-trust', () => ({
  readHookTrustEntries: (tomlPath: string) =>
    new Map(inMemoryStores.trustByToml.get(tomlPath) ?? []),
  removeHookTrustEntries: (tomlPath: string, keys: readonly string[]) => {
    const map = inMemoryStores.trustByToml.get(tomlPath)
    if (!map) {
      return
    }
    for (const key of keys) {
      map.delete(key)
    }
  }
}))

vi.mock('../grants/codex-trust-grant-ledger', () => ({
  readCodexTrustGrantLedgerHome: (runtimeHomePath: string) =>
    inMemoryStores.ledgerByHome.get(normalizeCodexTrustProjectPath(runtimeHomePath)) ?? null,
  removeCodexTrustGrantLedgerHome: (runtimeHomePath: string) => {
    inMemoryStores.ledgerByHome.delete(normalizeCodexTrustProjectPath(runtimeHomePath))
  }
}))

import {
  removeStaleWslRuntimeManagedHookTrustEntries,
  removeSystemManagedHookTrustEntries,
  removeWslRuntimeManagedHookTrustEntries
} from './codex-hook-trust-cleanup'
import { refreshWslRuntimeUserHooks } from '../../hooks/installation/codex-hook-wsl-runtime'

const TMP_PREFIX = 'orca-codex-trust-cleanup-'

function assertSafeTempDir(targetPath: string): string {
  const resolved = realpathSync(targetPath)
  if (resolved === realpathSync(homedir())) {
    throw new Error('Refusing to touch real home directory')
  }
  const tmpRoot = realpathSync(tmpdir())
  const prefix = `${tmpRoot}${tmpRoot.endsWith(sep) ? '' : sep}${TMP_PREFIX}`
  if (!resolved.startsWith(prefix)) {
    throw new Error(`Refusing to use non-temp path: ${resolved}`)
  }
  return resolved
}

describe('codex hook post-upgrade trust cleanup', () => {
  let tmpDir: string

  beforeEach(() => {
    inMemoryStores.trustByToml.clear()
    inMemoryStores.ledgerByHome.clear()
    tmpDir = mkdtempSync(join(tmpdir(), TMP_PREFIX))
  })

  afterEach(() => {
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(assertSafeTempDir(tmpDir), { recursive: true, force: true })
    }
  })

  it('removes prior pre-change readable and obsolete-mount WSL approvals before discarding the ledger on immediate disable', () => {
    const runtimeHome = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex'
    const tomlPath = `${runtimeHome}\\config.toml`
    const hooksJsonPath = join(tmpDir, 'hooks.json')
    const currentSourcePath = '/home/dev/.codex/hooks.json'
    const currentScriptPath = '/home/dev/.codex/.orca/agent-hooks/codex-hook.sh'
    const obsoleteSourcePath = '/mnt/wsl-old/home/dev/.codex/hooks.json'
    const obsoleteScriptPath = '/mnt/wsl-old/home/dev/.codex/.orca/agent-hooks/codex-hook.sh'

    const legacyCommand = wrapLegacyReadablePosixHookCommand(currentScriptPath)
    const currentCommand = wrapReadablePosixHookCommand(currentScriptPath)
    const obsoleteLegacyCommand = wrapLegacyReadablePosixHookCommand(obsoleteScriptPath)

    const legacyEntry: CodexTrustEntry = {
      sourcePath: currentSourcePath,
      eventLabel: 'stop',
      groupIndex: 0,
      handlerIndex: 0,
      command: legacyCommand,
      timeoutSec: 10
    }
    const currentEntry: CodexTrustEntry = {
      sourcePath: currentSourcePath,
      eventLabel: 'session_start',
      groupIndex: 0,
      handlerIndex: 0,
      command: currentCommand,
      timeoutSec: 10
    }
    const obsoleteLedgerEntry: CodexTrustEntry = {
      sourcePath: obsoleteSourcePath,
      eventLabel: 'stop',
      groupIndex: 0,
      handlerIndex: 0,
      command: obsoleteLegacyCommand,
      timeoutSec: 10
    }
    const userEntry: CodexTrustEntry = {
      sourcePath: currentSourcePath,
      eventLabel: 'stop',
      groupIndex: 1,
      handlerIndex: 0,
      command: 'echo user-hook',
      timeoutSec: 10
    }

    const legacyKey = computeCodexTrustKey(legacyEntry)
    const currentKey = computeCodexTrustKey(currentEntry)
    const obsoleteKey = computeCodexTrustKey(obsoleteLedgerEntry)
    const userKey = computeCodexTrustKey(userEntry)
    const codexGrantedLegacyHash =
      'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const codexGrantedObsoleteHash =
      'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

    inMemoryStores.trustByToml.set(
      tomlPath,
      new Map<string, CodexHookTrustState>([
        [legacyKey, { trustedHash: codexGrantedLegacyHash, enabled: true }],
        [currentKey, { trustedHash: computeCodexTrustedHash(currentEntry), enabled: true }],
        [obsoleteKey, { trustedHash: codexGrantedObsoleteHash, enabled: true }],
        [userKey, { trustedHash: computeCodexTrustedHash(userEntry), enabled: true }]
      ])
    )
    inMemoryStores.ledgerByHome.set(normalizeCodexTrustProjectPath(runtimeHome), {
      binary: null,
      entries: {
        [normalizeCodexHookTrustLookupKey(legacyKey)]: {
          signature: getCodexHookTrustSignature(legacyEntry),
          trustedHash: codexGrantedLegacyHash
        },
        [normalizeCodexHookTrustLookupKey(obsoleteKey)]: {
          signature: getCodexHookTrustSignature(obsoleteLedgerEntry),
          trustedHash: codexGrantedObsoleteHash
        }
      }
    })

    writeFileSync(
      hooksJsonPath,
      JSON.stringify({
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: legacyCommand, timeout: 10 }] },
            { hooks: [{ type: 'command', command: 'echo user-hook', timeout: 10 }] }
          ]
        }
      }),
      'utf-8'
    )

    const plan: CodexWslRuntimeHookInstallPlan = {
      wslDistro: 'Ubuntu',
      linuxRuntimeHome: '/home/dev/.codex',
      configPath: hooksJsonPath,
      tomlPath,
      scriptPath: join(tmpDir, 'codex-hook.sh'),
      trustConfigPath: currentSourcePath,
      commandScriptPath: currentScriptPath
    }

    const status = refreshWslRuntimeUserHooks(plan)
    expect(status.state).toBe('not_installed')

    const remaining = inMemoryStores.trustByToml.get(tomlPath)!
    expect([...remaining.keys()]).toEqual([userKey])
    expect(inMemoryStores.ledgerByHome.size).toBe(0)
  })

  it('removes self-computed pre-change readable WSL approvals via both direct and stale cleanup helpers', () => {
    const runtimeHome = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex'
    const tomlPath = `${runtimeHome}\\config.toml`
    const sourcePath = '/home/dev/.codex/hooks.json'
    const scriptPath = '/home/dev/.codex/.orca/agent-hooks/codex-hook.sh'
    const legacyEntry: CodexTrustEntry = {
      sourcePath,
      eventLabel: 'stop',
      groupIndex: 0,
      handlerIndex: 0,
      command: wrapLegacyReadablePosixHookCommand(scriptPath),
      timeoutSec: 10
    }
    const key = computeCodexTrustKey(legacyEntry)
    const hash = computeCodexTrustedHash(legacyEntry)

    const plan: CodexWslRuntimeHookInstallPlan = {
      wslDistro: 'Ubuntu',
      linuxRuntimeHome: '/home/dev/.codex',
      configPath: join(tmpDir, 'hooks.json'),
      tomlPath,
      scriptPath: join(tmpDir, 'codex-hook.sh'),
      trustConfigPath: sourcePath,
      commandScriptPath: scriptPath
    }

    // Direct cleanup helper removes pre-change readable approval.
    inMemoryStores.trustByToml.set(tomlPath, new Map([[key, { trustedHash: hash, enabled: true }]]))
    removeWslRuntimeManagedHookTrustEntries(plan)
    expect(inMemoryStores.trustByToml.get(tomlPath)!.size).toBe(0)

    // Stale cleanup helper also removes pre-change readable approval.
    inMemoryStores.trustByToml.set(tomlPath, new Map([[key, { trustedHash: hash, enabled: true }]]))
    removeStaleWslRuntimeManagedHookTrustEntries(tomlPath, [])
    expect(inMemoryStores.trustByToml.get(tomlPath)!.size).toBe(0)
  })

  it.skipIf(process.platform === 'win32')(
    'removes prior form 2 POSIX approvals (self-computed and ledger-backed) on immediate opt-out',
    () => {
      const [form2Command] = getPreviousCodexHookCommands('linux')
      expect(form2Command).toBeDefined()
      const systemHome = join(tmpDir, '.codex')
      const tomlPath = join(systemHome, 'config.toml')
      const sourcePath = join(systemHome, 'hooks.json')

      const selfComputedEntry: CodexTrustEntry = {
        sourcePath,
        eventLabel: 'stop',
        groupIndex: 0,
        handlerIndex: 0,
        command: form2Command!,
        timeoutSec: 10,
        statusMessage: getCodexManagedHookStatusMessage(form2Command!)
      }
      const ledgerEntry: CodexTrustEntry = {
        sourcePath,
        eventLabel: 'session_start',
        groupIndex: 0,
        handlerIndex: 0,
        command: form2Command!,
        timeoutSec: 10,
        statusMessage: getCodexManagedHookStatusMessage(form2Command!)
      }
      const userEntry: CodexTrustEntry = {
        sourcePath,
        eventLabel: 'stop',
        groupIndex: 1,
        handlerIndex: 0,
        command: 'echo user-hook',
        timeoutSec: 10
      }

      const selfKey = computeCodexTrustKey(selfComputedEntry)
      const ledgerKey = computeCodexTrustKey(ledgerEntry)
      const userKey = computeCodexTrustKey(userEntry)
      const codexHash = 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'

      inMemoryStores.trustByToml.set(
        tomlPath,
        new Map<string, CodexHookTrustState>([
          [selfKey, { trustedHash: computeCodexTrustedHash(selfComputedEntry), enabled: true }],
          [ledgerKey, { trustedHash: codexHash, enabled: true }],
          [userKey, { trustedHash: computeCodexTrustedHash(userEntry), enabled: true }]
        ])
      )
      inMemoryStores.ledgerByHome.set(normalizeCodexTrustProjectPath(systemHome), {
        binary: null,
        entries: {
          [normalizeCodexHookTrustLookupKey(ledgerKey)]: {
            signature: getCodexHookTrustSignature(ledgerEntry),
            trustedHash: codexHash
          }
        }
      })

      removeSystemManagedHookTrustEntries(systemHome, [sourcePath], [], tomlPath)

      const remaining = inMemoryStores.trustByToml.get(tomlPath)!
      expect([...remaining.keys()]).toEqual([userKey])
      expect(inMemoryStores.ledgerByHome.size).toBe(0)
    }
  )
})
