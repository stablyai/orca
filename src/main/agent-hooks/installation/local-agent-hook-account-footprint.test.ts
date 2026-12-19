import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildCodexHookCommand } from '../../codex/hooks/definitions/codex-hook-command-form'
import {
  computeOrcaCodexHookHashes,
  getManagedScriptPath
} from '../../codex/hooks/definitions/codex-hook-definition'
import {
  createCodexHookFootprintReader,
  readCodexTrustRecordsFootprint
} from '../../codex/hooks/reconciliation/codex-hook-footprint'
import { getRealHomeHookKeySourcePaths } from '../../codex/hooks/reconciliation/codex-real-home-hooks-json'
import {
  isDamagedAgentHookFootprintRead,
  readAgentHookFootprintFile
} from './agent-hook-footprint-file'
import {
  inspectHookEventRegistrations,
  readHookJsonFootprint
} from './agent-hook-registration-footprint'
import { createManagedCommandMatcher } from './commands/managed-hook-command-matching'
import { readManagedHookScriptFootprint } from './managed-hook-script-footprint'

const roots: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'orca-hook-footprint-'))
  roots.push(root)
  const userHome = join(root, 'home')
  const dataRoot = join(root, 'profile')
  const codexHome = join(userHome, '.codex')
  vi.stubEnv('HOME', userHome)
  vi.stubEnv('USERPROFILE', userHome)
  vi.stubEnv('CODEX_HOME', codexHome)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(userHome, '.claude'))
  vi.stubEnv('ORCA_USER_DATA_PATH', dataRoot)
  return { userHome, dataRoot, codexHome }
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

describe('agent hook footprint readers', () => {
  it('treats NUL-filled, zero-byte, and short reads as unknown before permissive parsing', () => {
    const { codexHome } = fixture()
    const nulPath = join(codexHome, 'nul.txt')
    const emptyPath = join(codexHome, 'empty.txt')
    write(nulPath, '\0\0\0\0')
    write(emptyPath, '')

    expect(readAgentHookFootprintFile(nulPath, () => 'absent')).toBe('unknown')
    expect(readAgentHookFootprintFile(emptyPath, () => 'absent')).toBe('unknown')
    expect(isDamagedAgentHookFootprintRead(Buffer.from('ok'), 4)).toBe(true)
    expect(isDamagedAgentHookFootprintRead(Buffer.from('ok'), 2)).toBe(false)

    const configToml = join(codexHome, 'config.toml')
    write(configToml, '')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')

    write(configToml, '\0\0\0\0')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')
  })

  it('yields unknown rather than absent for unsupported registration and Codex config shapes', () => {
    const { userHome, codexHome } = fixture()
    const claudeMatcher = createManagedCommandMatcher('claude-hook.sh')
    const settingsPath = join(userHome, '.claude', 'settings.json')

    write(
      settingsPath,
      '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"printf user-hook"}]}]}}'
    )
    expect(
      readHookJsonFootprint(settingsPath, ({ hooks }) =>
        inspectHookEventRegistrations(hooks, claudeMatcher)
      )
    ).toBe('absent')

    write(settingsPath, '{"hooks":{"Stop":[{"hooks":[{"type":"command"}]}]}}')
    expect(
      readHookJsonFootprint(settingsPath, ({ hooks }) =>
        inspectHookEventRegistrations(hooks, claudeMatcher)
      )
    ).toBe('unknown')

    write(
      settingsPath,
      '{"hooks":{"Stop":[{"Command":"/bin/sh /old/agent-hooks/claude-hook.sh"}]}}'
    )
    expect(
      readHookJsonFootprint(settingsPath, ({ hooks }) =>
        inspectHookEventRegistrations(hooks, claudeMatcher)
      )
    ).toBe('unknown')

    write(
      settingsPath,
      '{"hooks":{"Stop":[{"command":"/bin/sh","args":["/old/agent-hooks/claude-hook.sh"]}]}}'
    )
    expect(
      readHookJsonFootprint(settingsPath, ({ hooks }) =>
        inspectHookEventRegistrations(hooks, claudeMatcher)
      )
    ).toBe('unknown')

    const configToml = join(codexHome, 'config.toml')
    write(configToml, 'model = "example"\n')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('absent')

    write(configToml, 'hooks.state = 7\n')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')

    write(configToml, 'hooks = 7\n')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')

    write(configToml, '[hooks.state."not-a-trust-key"]\ntrusted_hash = "sha256:abc"\n')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')

    const hooksJson = join(codexHome, 'hooks.json')
    const retired = JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: 'command', command: '/bin/sh "/old/agent-hooks/codex-hook.sh"' }] }
        ]
      }
    })
    write(hooksJson, retired)
    expect(createCodexHookFootprintReader()(codexHome)).toBe('present')
    expect(readFileSync(hooksJson, 'utf8')).toBe(retired)
  })

  it('reads standalone and damaged Codex trust records independently of config.toml trust states', () => {
    const { dataRoot, codexHome } = fixture()
    const ledgerPath = join(dataRoot, 'codex-runtime-home', 'trust-grant-ledger.json')
    const memoPath = join(dataRoot, 'codex-hook-trust.json')

    expect(createCodexHookFootprintReader()(codexHome)).toBe('absent')
    expect(readCodexTrustRecordsFootprint()).toBe('absent')

    write(ledgerPath, '{"version":1')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')
    expect(readCodexTrustRecordsFootprint()).toBe('unknown')

    write(
      ledgerPath,
      JSON.stringify({
        version: 1,
        homes: {
          [codexHome]: {
            binary: null,
            entries: {
              'k:stop:0:0': { signature: 'sig', trustedHash: 'sha256:abc' }
            }
          }
        }
      })
    )
    expect(createCodexHookFootprintReader()(codexHome)).toBe('present')
    expect(readCodexTrustRecordsFootprint()).toBe('present')

    write(ledgerPath, JSON.stringify({ version: 1, homes: {} }))
    expect(createCodexHookFootprintReader()(codexHome)).toBe('absent')

    write(memoPath, '{"binaries":')
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')

    write(
      memoPath,
      JSON.stringify({
        binaries: {},
        versions: {
          '0.150.0': { command: '/bin/sh codex-hook.sh', hashes: { stop: 'sha256:abc' } }
        }
      })
    )
    expect(createCodexHookFootprintReader()(codexHome)).toBe('present')

    rmSync(memoPath, { force: true })
    rmSync(ledgerPath, { force: true })

    mkdirSync(codexHome, { recursive: true })
    const [source] = getRealHomeHookKeySourcePaths(join(codexHome, 'hooks.json'))
    const command = buildCodexHookCommand(getManagedScriptPath())
    const hash = computeOrcaCodexHookHashes(command).stop
    const approvalKey = JSON.stringify(`${source}:stop:0:0`)
    const configToml = join(codexHome, 'config.toml')

    write(configToml, `[hooks.state.${approvalKey}]\ntrusted_hash = "sha256:unattributed"\n`)
    expect(createCodexHookFootprintReader()(codexHome)).toBe('unknown')

    write(configToml, `[hooks.state.${approvalKey}]\ntrusted_hash = "${hash}"\n`)
    expect(createCodexHookFootprintReader()(codexHome)).toBe('present')
  })

  it('recognizes managed hook scripts, Windows wrappers, and Grok owner markers', () => {
    const { userHome, dataRoot } = fixture()
    const scripts = join(userHome, '.orca', 'agent-hooks')
    write(join(scripts, 'user-hook.sh'), '#!/bin/sh\n')
    expect(readManagedHookScriptFootprint(userHome, dataRoot)).toBe('absent')

    const cursorWrapper = join(scripts, 'cursor-before-submit-prompt-hook.cmd')
    write(cursorWrapper, '@echo off\r\n')
    expect(readManagedHookScriptFootprint(userHome, dataRoot)).toBe('present')
    rmSync(cursorWrapper, { force: true })

    const grokOwner = join(
      scripts,
      'grok-owners',
      'owner-11111111-1111-4111-8111-111111111111.json'
    )
    write(grokOwner, '{"token":"11111111-1111-4111-8111-111111111111","pid":1}\n')
    expect(readManagedHookScriptFootprint(userHome, dataRoot)).toBe('present')
    rmSync(grokOwner, { force: true })

    write(join(scripts, 'jcode-hook.sh'), '#!/bin/sh\n')
    expect(readManagedHookScriptFootprint(userHome, dataRoot)).toBe('present')
  })
})
