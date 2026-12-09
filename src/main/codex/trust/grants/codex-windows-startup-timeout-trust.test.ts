import { mkdtempSync, rmSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  CODEX_EVENT_LABEL,
  buildCodexManagedHook,
  getCodexManagedHookStatusMessage
} from '../../hooks/definitions/codex-hook-definition'
import { removeCodexManagedHookTrustEntries } from './codex-managed-trust-reconciliation'
import {
  readHookTrustEntries,
  upsertHookTrustEntries,
  type CodexTrustEntry
} from '../toml/config-toml-trust'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const windowsCommand = String.raw`"C:\Users\dev\.orca\agent-hooks\codex-hook.cmd"`
const posixCommand = '/home/dev/.orca/agent-hooks/codex-hook.sh'

it('gives only the Windows SessionStart hook a longer timeout', () => {
  expect(buildCodexManagedHook(windowsCommand, 'SessionStart').timeout).toBe(30)
  expect(buildCodexManagedHook(windowsCommand, 'PreToolUse').timeout).toBe(10)
  expect(buildCodexManagedHook(posixCommand, 'SessionStart').timeout).toBe(10)
})

it('keeps owning SessionStart trust grants made with either the 10s or the 30s timeout', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-startup-timeout-trust-'))
  try {
    const sourcePath = join(root, 'hooks.json')
    const tomlPath = join(root, 'config.toml')
    const entry = (timeoutSec: number): CodexTrustEntry => ({
      sourcePath,
      eventLabel: CODEX_EVENT_LABEL.SessionStart,
      groupIndex: 0,
      handlerIndex: 0,
      command: windowsCommand,
      timeoutSec,
      statusMessage: getCodexManagedHookStatusMessage(windowsCommand)
    })
    for (const timeoutSec of [10, 30]) {
      upsertHookTrustEntries(tomlPath, [entry(timeoutSec)])
      expect(readHookTrustEntries(tomlPath).size).toBe(1)
      removeCodexManagedHookTrustEntries({
        tomlPath,
        runtimeHomePath: join(root, 'codex-home'),
        sourcePaths: [sourcePath],
        command: windowsCommand,
        managedEventLabels: new Set([CODEX_EVENT_LABEL.SessionStart]),
        timeoutSec: 10
      })
      expect(readHookTrustEntries(tomlPath).size).toBe(0)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
