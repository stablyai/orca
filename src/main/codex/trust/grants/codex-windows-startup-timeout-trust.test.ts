import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  CODEX_EVENT_LABEL,
  buildCodexManagedHook,
  getCodexManagedHookStatusMessage
} from '../../hooks/definitions/codex-hook-definition'
import { computeCodexTrustKey, computeCodexTrustedHash } from '../identity/codex-trust-identity'
import { getCodexManagedHookTrustEntryKeys } from './codex-managed-trust-reconciliation'
import type { CodexTrustEntry } from '../toml/config-toml-trust'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const windowsCommand = String.raw`"C:\Users\dev\.orca\agent-hooks\codex-hook.cmd"`
const posixCommand = '/home/dev/.orca/agent-hooks/codex-hook.sh'

it('gives only the Windows SessionStart hook a longer timeout', () => {
  expect(buildCodexManagedHook(windowsCommand, 'SessionStart').timeout).toBe(30)
  expect(buildCodexManagedHook(windowsCommand, 'PreToolUse').timeout).toBe(10)
  expect(buildCodexManagedHook(posixCommand, 'SessionStart').timeout).toBe(10)
})

it('keeps owning SessionStart trust grants made with either the 10s or the 30s timeout', () => {
  const sourcePath = join(tmpdir(), 'hooks.json')
  const entry = (timeoutSec: number): CodexTrustEntry => ({
    sourcePath,
    eventLabel: CODEX_EVENT_LABEL.SessionStart,
    groupIndex: 0,
    handlerIndex: 0,
    command: windowsCommand,
    timeoutSec,
    statusMessage: getCodexManagedHookStatusMessage(windowsCommand)
  })
  const options = {
    runtimeHomePath: join(tmpdir(), 'codex-home'),
    sourcePaths: [sourcePath] as const,
    command: windowsCommand,
    managedEventLabels: new Set([CODEX_EVENT_LABEL.SessionStart]),
    timeoutSec: 10
  }
  for (const timeoutSec of [10, 30]) {
    const key = computeCodexTrustKey(entry(timeoutSec))
    const states = new Map([[key, { trustedHash: computeCodexTrustedHash(entry(timeoutSec)) }]])
    expect(getCodexManagedHookTrustEntryKeys(states, options)).toEqual([key])
  }
})
