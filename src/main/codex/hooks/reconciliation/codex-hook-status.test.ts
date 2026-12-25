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

type HookEdit = { matcher?: string; timeout?: number; async?: boolean; statusMessage?: string }

function expectFileUnchanged(path: string, before: Buffer): void {
  const after = readFileSync(path)
  expect(after.length).toBe(before.length)
  expect(after.equals(before)).toBe(true)
}

// Codex clamps Interrupt to 3 s and ignores a matcher on Stop and Interrupt.
it.each([
  {
    eventName: 'PreToolUse',
    same: [{}, { async: false }],
    changed: [
      { timeout: 15 },
      { timeout: undefined },
      { matcher: 'Bash' },
      { async: true },
      { statusMessage: 'Changed' }
    ]
  },
  {
    eventName: 'Interrupt',
    same: [{}, { timeout: 10 }, { matcher: 'ignored' }],
    changed: [{ timeout: 2 }, { timeout: undefined }]
  },
  { eventName: 'Stop', same: [{ matcher: 'ignored' }], changed: [{ timeout: 15 }] }
] satisfies { eventName: keyof typeof CODEX_EVENT_LABEL; same: HookEdit[]; changed: HookEdit[] }[])(
  'reports an edit Codex would hash differently at an approved $eventName slot',
  ({ eventName, same, changed }) => {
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
        { kind: 'hashes', codexVersion: '0.180.0', hashes },
        { kind: 'hashes', codexVersion: '0.120.0', hashes: { [eventLabel]: null } }
      ] as const
      const checkStatus = ({ matcher, ...fields }: HookEdit, expected: 'installed' | 'partial') => {
        const hooks = {
          [eventName]: [{ matcher, hooks: [{ ...hook, timeout: approvedTimeout, ...fields }] }]
        }
        const config = Buffer.from(JSON.stringify({ hooks }))
        writeFileSync(home.hooksJsonPath, config)
        for (const answer of answers) {
          const status = readCodexHookHomeStatus(root, answer)
          expect(status.state).toBe(expected)
          if (expected === 'partial') {
            expect(status.detail).toContain(
              `Managed hook differs from Orca's for events: ${eventName}`
            )
            if (answer.kind === 'pending') {
              expect(status.detail).toContain(answer.failure)
            }
          }
          expectFileUnchanged(home.hooksJsonPath, config)
          expectFileUnchanged(home.tomlPath, approval)
        }
      }

      same.forEach((edit) => checkStatus(edit, 'installed'))
      changed.forEach((edit) => checkStatus(edit, 'partial'))
      checkStatus({}, 'installed')
    } finally {
      vi.unstubAllEnvs()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
