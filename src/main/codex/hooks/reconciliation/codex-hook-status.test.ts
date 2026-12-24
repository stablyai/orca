import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getManagedCodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import { upsertHookTrustEntries } from '../../trust/toml/config-toml-trust'
import { buildCodexHookCommand } from '../definitions/codex-hook-command-form'
import {
  buildCodexManagedHook,
  CODEX_EVENT_LABEL,
  computeOrcaCodexHookHashes,
  getManagedScriptPath
} from '../definitions/codex-hook-definition'
import { readCodexHookHomeStatus } from './codex-hook-status'

function expectFileUnchanged(path: string, before: Buffer): void {
  const after = readFileSync(path)
  expect(after.length).toBe(before.length)
  expect(after.equals(before)).toBe(true)
}

it.each(['PreToolUse', 'Interrupt'] as const)(
  'reports a timeout edit at an approved %s slot before and after Codex answers',
  (eventName) => {
    const root = mkdtempSync(join(tmpdir(), 'orca-hook-status-'))
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    try {
      const home = getManagedCodexHookHome(root)
      const command = buildCodexHookCommand(getManagedScriptPath())
      const hook = buildCodexManagedHook(command, eventName)
      const eventLabel = CODEX_EVENT_LABEL[eventName]
      const approvedTimeout = eventName === 'Interrupt' ? 3 : hook.timeout
      upsertHookTrustEntries(home.tomlPath, [
        {
          sourcePath: home.keySourcePaths[0],
          eventLabel,
          groupIndex: 0,
          handlerIndex: 0,
          command,
          timeoutSec: approvedTimeout,
          statusMessage: hook.statusMessage,
          enabled: true
        }
      ])
      const approval = readFileSync(home.tomlPath)
      const hashes = { [eventLabel]: computeOrcaCodexHookHashes(command)[eventLabel] }
      const answers = [
        { kind: 'pending', failure: 'Waiting for the Codex process' },
        { kind: 'hashes', codexVersion: '0.180.0', hashes }
      ] as const
      const checkStatus = (timeout: number | undefined, expected: 'installed' | 'partial') => {
        const hooks = { [eventName]: [{ hooks: [{ ...hook, timeout }] }] }
        const config = Buffer.from(JSON.stringify({ hooks }))
        writeFileSync(home.hooksJsonPath, config)
        for (const answer of answers) {
          const status = readCodexHookHomeStatus(root, answer)
          expect(status.state).toBe(expected)
          if (expected === 'partial') {
            expect(status.detail).toContain(eventName)
            if (answer.kind === 'pending') {
              expect(status.detail).toContain(answer.failure)
            }
          }
          expectFileUnchanged(home.hooksJsonPath, config)
          expectFileUnchanged(home.tomlPath, approval)
        }
      }

      checkStatus(approvedTimeout, 'installed')
      checkStatus(15, 'partial')
      checkStatus(undefined, 'partial')
      checkStatus(approvedTimeout, 'installed')
    } finally {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
