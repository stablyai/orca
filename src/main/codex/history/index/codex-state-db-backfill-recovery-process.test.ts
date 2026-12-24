import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import type { CodexAppServerSpawn } from '../../app-server/codex-app-server-process-tree-kill'
import { spawnCodexBackfillRecoveryProcess } from './codex-state-db-backfill-recovery-process'

const originalPlatform = process.platform

function fakeChild(): ChildProcess {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawnCodexBackfillRecoveryProcess and LegacyProviderChild only access EventEmitter, pid, kill, stdio streams, exitCode, and signalCode.
  return Object.assign(new EventEmitter(), {
    pid: 1234,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdio: [],
    exitCode: null,
    signalCode: null,
    kill: () => true
  }) as unknown as ChildProcess
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

describe('spawnCodexBackfillRecoveryProcess', () => {
  it('disables plugins for native backfill recovery app-server spawns', () => {
    const captured: (readonly string[])[] = []
    const spawnProcess: CodexAppServerSpawn = (_cmd, args) => {
      captured.push(args)
      return fakeChild()
    }
    spawnCodexBackfillRecoveryProcess('/tmp/codex-home', spawnProcess, () => 'codex')

    expect(captured).toHaveLength(1)
    expect(captured[0].slice(-5)).toEqual([
      '-c',
      'approval_policy=on-request',
      '-c',
      'features.plugins=false',
      'app-server'
    ])
  })

  it('disables plugins for WSL backfill recovery app-server spawns', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const captured: (readonly string[])[] = []
    const spawnProcess: CodexAppServerSpawn = (_cmd, args) => {
      captured.push(args)
      return fakeChild()
    }
    spawnCodexBackfillRecoveryProcess(
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\.codex',
      spawnProcess,
      () => 'codex'
    )

    expect(captured).toHaveLength(1)
    expect(captured[0].at(-1)).toContain(
      "exec \"$resolved\" '\\''-c'\\'' '\\''approval_policy=on-request'\\'' '\\''-c'\\'' '\\''features.plugins=false'\\'' '\\''app-server'\\''"
    )
  })
})
