import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getManagedCodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import { upsertHookTrustEntries } from '../../trust/toml/config-toml-trust'
import { buildCodexHookCommand } from '../definitions/codex-hook-command-form'
import {
  buildCodexManagedHook,
  computeOrcaCodexHookHashes,
  getManagedScriptPath
} from '../definitions/codex-hook-definition'
import { readCodexHookHomeStatus } from './codex-hook-status'

it('reports a timeout edit at an approved slot before and after Codex answers', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-hook-status-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  try {
    const home = getManagedCodexHookHome(root)
    const command = buildCodexHookCommand(getManagedScriptPath())
    const hook = buildCodexManagedHook(command, 'PreToolUse')
    upsertHookTrustEntries(home.tomlPath, [
      {
        sourcePath: home.keySourcePaths[0],
        eventLabel: 'pre_tool_use',
        groupIndex: 0,
        handlerIndex: 0,
        command,
        timeoutSec: hook.timeout,
        statusMessage: hook.statusMessage,
        enabled: true
      }
    ])
    const hashes = { pre_tool_use: computeOrcaCodexHookHashes(command).pre_tool_use }
    const states = (timeout: number | undefined) => {
      const hooks = { PreToolUse: [{ hooks: [{ ...hook, timeout }] }] }
      writeFileSync(home.hooksJsonPath, JSON.stringify({ hooks }))
      return [
        readCodexHookHomeStatus(root, null).state,
        readCodexHookHomeStatus(root, { kind: 'hashes', codexVersion: '0.180.0', hashes }).state
      ]
    }

    expect(states(hook.timeout)).toEqual(['installed', 'installed'])
    expect(states(15)).toEqual(['partial', 'partial'])
    expect(states(undefined)).toEqual(['partial', 'partial'])
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
})
