import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  CODEX_EVENT_LABEL,
  buildCodexManagedHook,
  getCodexManagedHookStatusMessage
} from '../../hooks/definitions/codex-hook-definition'
import { getCodexHookTrustSignature } from '../../hooks/definitions/codex-hook-identity'
import { writeCodexHookApprovalsBeforeEntries } from '../hooks/codex-hook-approval-first-write'
import { findStopgapOrcaHashes } from '../hooks/codex-hook-orca-approvals'
import { removeCodexManagedHookTrustEntries } from './codex-managed-trust-reconciliation'
import {
  readHookTrustEntries,
  upsertHookTrustEntries,
  type CodexTrustEntry
} from '../toml/config-toml-trust'
import {
  computeCodexTrustKey,
  normalizeCodexHookTrustLookupKey
} from '../identity/codex-trust-identity'
import { writeCodexTrustGrantLedgerHome } from './codex-trust-grant-ledger'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

const windowsCommand = String.raw`"C:\Users\dev\.orca\agent-hooks\codex-hook.cmd"`
const posixCommand = '/home/dev/.orca/agent-hooks/codex-hook.sh'

// Keeps the grant ledger out of a real Orca profile.
function inTempUserData(run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'orca-hook-timeout-trust-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  try {
    run(root)
  } finally {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  }
}

it('gives Windows hooks 30s, leaving the Interrupt cap and POSIX timeouts alone', () => {
  for (const eventName of ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop'] as const) {
    expect(buildCodexManagedHook(windowsCommand, eventName).timeout).toBe(30)
    expect(buildCodexManagedHook(posixCommand, eventName).timeout).toBe(10)
  }
  expect(buildCodexManagedHook(windowsCommand, 'Interrupt').timeout).toBe(3)
})

it('reuses a standing approval only once the hook is written with the 30s timeout', () => {
  const sourcePath = 'C:/codex/hooks.json'
  const key = computeCodexTrustKey({
    sourcePath,
    eventLabel: 'pre_tool_use',
    groupIndex: 0,
    handlerIndex: 0
  })
  const reusedHash = (timeout: number) =>
    findStopgapOrcaHashes({
      trustStates: new Map([[key, { trustedHash: 'sha256:approved' }]]),
      hooks: {
        PreToolUse: [{ hooks: [{ type: 'command', command: windowsCommand, timeout }] }]
      },
      keySourcePaths: [sourcePath],
      command: windowsCommand,
      knownOrcaHashes: [{ pre_tool_use: 'sha256:approved' }]
    }).pre_tool_use

  expect(reusedHash(10)).not.toBe('sha256:approved')
  expect(reusedHash(30)).toBe('sha256:approved')
})

it('keeps owning SessionStart trust grants made with either the 10s or the 30s timeout', () => {
  inTempUserData((root) => {
    const sourcePath = join(root, 'hooks.json')
    const tomlPath = join(root, 'config.toml')
    const runtimeHomePath = join(root, 'codex-home')
    const entry = (timeoutSec: number): CodexTrustEntry => ({
      sourcePath,
      eventLabel: CODEX_EVENT_LABEL.SessionStart,
      groupIndex: 0,
      handlerIndex: 0,
      command: windowsCommand,
      timeoutSec,
      statusMessage: getCodexManagedHookStatusMessage(windowsCommand)
    })
    const removesGrant = (granted: CodexTrustEntry): void => {
      upsertHookTrustEntries(tomlPath, [granted])
      expect(readHookTrustEntries(tomlPath).size).toBe(1)
      removeCodexManagedHookTrustEntries({
        tomlPath,
        runtimeHomePath,
        sourcePaths: [sourcePath],
        command: windowsCommand,
        managedEventLabels: new Set([CODEX_EVENT_LABEL.SessionStart]),
        timeoutSec: 10
      })
      expect(readHookTrustEntries(tomlPath).size).toBe(0)
    }

    removesGrant(entry(10))
    removesGrant(entry(30))
    // Codex's own hash for the 30s hook, which only the grant ledger knows.
    writeCodexTrustGrantLedgerHome(runtimeHomePath, {
      binary: null,
      entries: {
        [normalizeCodexHookTrustLookupKey(computeCodexTrustKey(entry(30)))]: {
          signature: getCodexHookTrustSignature(entry(30)),
          trustedHash: 'sha256:from-codex'
        }
      }
    })
    removesGrant({ ...entry(30), trustedHash: 'sha256:from-codex' })
  })
})

it('takes the 30s approval back when hooks.json keeps the 10s hook', () => {
  inTempUserData((root) => {
    const hooksJsonPath = join(root, 'hooks.json')
    const tomlPath = join(root, 'config.toml')
    const approval = (timeoutSec: number, trustedHash: string): CodexTrustEntry => ({
      sourcePath: hooksJsonPath,
      eventLabel: CODEX_EVENT_LABEL.PreToolUse,
      groupIndex: 0,
      handlerIndex: 0,
      command: windowsCommand,
      timeoutSec,
      trustedHash,
      enabled: true
    })
    const hook = { type: 'command', command: windowsCommand, timeout: 10 }
    writeFileSync(hooksJsonPath, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [hook] }] } }))
    upsertHookTrustEntries(tomlPath, [approval(10, 'sha256:at-10s')])

    expect(() =>
      writeCodexHookApprovalsBeforeEntries(
        tomlPath,
        [approval(30, 'sha256:at-30s')],
        () => {
          throw new Error('publication failed')
        },
        hooksJsonPath
      )
    ).toThrow('publication failed')

    const key = computeCodexTrustKey(approval(10, 'sha256:at-10s'))
    expect(readHookTrustEntries(tomlPath).get(key)?.trustedHash).toBe('sha256:at-10s')
  })
})
