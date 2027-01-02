import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  STORAGE_ADMISSION_ENFORCED_ENV,
  STORAGE_ADMISSION_POLICY_PATH_ENV,
  resetStorageAdmissionPolicyCacheForTests,
  type StorageAdmissionHostPolicy
} from './index'
import { DaemonTerminalAdmission } from '../daemon/server/daemon-terminal-admission'
import { spawnAndPublishSession } from '../daemon/terminal-host/terminal-host-session-publish'
import { createPtySubprocess } from '../daemon/pty-subprocess/pty-subprocess'
import type { SpawnedDaemonPty } from '../daemon/pty-subprocess/native-pty-spawn'
import type { Session } from '../daemon/sessions/session'
import type { DaemonRequest } from '../daemon/protocol/daemon-rpc-contract'
import type { CreateOrAttachOptions } from '../daemon/terminal-host/terminal-host-create-contract'
import type { TerminalHost } from '../daemon/terminal-host/terminal-host'

const nativeSpawnSpy = vi.hoisted(() =>
  vi.fn(async (args: { shellPath: string; spawnCwd: string }): Promise<SpawnedDaemonPty> => {
    let onExitListener: ((event: { exitCode: number; signal?: number }) => void) | null = null
    return {
      shellPath: args.shellPath,
      spawnCwd: args.spawnCwd,
      reportsChildExitStatus: true,
      process: {
        pid: 4242,
        cols: 80,
        rows: 24,
        process: args.shellPath,
        handleFlowControl: false,
        onData: () => ({ dispose: () => {} }),
        onExit: (listener) => {
          onExitListener = listener
          return { dispose: () => {} }
        },
        write: () => {},
        resize: () => {},
        clear: () => {},
        pause: () => {},
        resume: () => {},
        kill: () => {
          onExitListener?.({ exitCode: 0 })
        }
      }
    }
  })
)

vi.mock('../daemon/pty-subprocess/native-pty-spawn', () => ({
  spawnNativeDaemonPty: nativeSpawnSpy
}))

type CreateOrAttachRequest = Extract<DaemonRequest, { type: 'createOrAttach' }>

function readHelperCalls(counterPath: string): number {
  if (!existsSync(counterPath)) {
    return 0
  }
  const content = readFileSync(counterPath, 'utf8').trim()
  return content.length === 0 ? 0 : content.split('\n').length
}

function createHarness(sessions: Map<string, Session>): DaemonTerminalAdmission {
  const host = {
    createOrAttach: (opts: CreateOrAttachOptions) =>
      spawnAndPublishSession(
        opts,
        {
          sessions,
          assertCreateAllowed: () => {},
          sessionTeardown: {
            get: () => undefined,
            settle: async () => {}
          } as unknown as Parameters<typeof spawnAndPublishSession>[1]['sessionTeardown'],
          killedTombstones: {
            clearForCreate: () => {}
          } as unknown as Parameters<typeof spawnAndPublishSession>[1]['killedTombstones'],
          spawnSubprocess: createPtySubprocess,
          spawnGate: undefined,
          onDeadSessionRemoved: () => {},
          onSessionCreated: () => {},
          onSessionExit: () => {}
        },
        { size: { cols: opts.cols, rows: opts.rows }, wslDistro: undefined },
        () => {}
      ),
    detach: () => {}
  } as unknown as TerminalHost

  const client = { authenticatedPairEstablished: true, streamSocket: {} }
  return new DaemonTerminalAdmission({
    host,
    connections: {
      get: () => client
    } as unknown as ConstructorParameters<typeof DaemonTerminalAdmission>[0]['connections'],
    endpoint: {
      hasLostOwnership: () => false
    } as unknown as ConstructorParameters<typeof DaemonTerminalAdmission>[0]['endpoint'],
    preparations: {
      register: () => ({ canceled: false, controller: new AbortController() }),
      prepareUnlessCanceled: async () => {},
      finish: () => {}
    } as unknown as ConstructorParameters<typeof DaemonTerminalAdmission>[0]['preparations'],
    attachments: {
      clientIdForSession: () => undefined,
      attach: () => {},
      lastInputAt: () => undefined,
      release: () => {}
    } as unknown as ConstructorParameters<typeof DaemonTerminalAdmission>[0]['attachments'],
    historySeedTransfers: {
      take: () => []
    } as unknown as ConstructorParameters<
      typeof DaemonTerminalAdmission
    >[0]['historySeedTransfers'],
    transientFactRelay: {
      isBackgrounded: () => false,
      onSessionData: () => {},
      onSessionExit: () => {}
    } as unknown as ConstructorParameters<typeof DaemonTerminalAdmission>[0]['transientFactRelay'],
    streamDataBatcher: {
      refreshSessionDroppability: () => {},
      enqueueControlEvent: () => {},
      enqueue: () => {},
      flush: () => {}
    } as unknown as ConstructorParameters<typeof DaemonTerminalAdmission>[0]['streamDataBatcher'],
    log: {
      log: () => {}
    } as unknown as ConstructorParameters<typeof DaemonTerminalAdmission>[0]['log'],
    isAcceptingWork: () => true,
    requestEndpointRetirement: () => {},
    reevaluateIdleShutdown: () => {},
    hostTerminalUsage: () => ({ terminalsInUse: 0, maxTerminals: 64 })
  })
}

function makeRequest(
  sessionId: string,
  cwd: string,
  overrides: Partial<CreateOrAttachRequest['payload']> = {}
): CreateOrAttachRequest {
  return {
    id: `req-${sessionId}`,
    type: 'createOrAttach',
    payload: {
      sessionId,
      cols: 80,
      rows: 24,
      cwd,
      env: {},
      ...overrides
    }
  }
}

describe.skipIf(process.platform === 'win32')('daemon launch intent propagation', () => {
  const savedPolicyPath = process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]
  const savedEnforced = process.env[STORAGE_ADMISSION_ENFORCED_ENV]
  const tempDirs: string[] = []
  const sessions = new Map<string, Session>()

  afterEach(() => {
    for (const session of sessions.values()) {
      session.dispose()
    }
    sessions.clear()
    nativeSpawnSpy.mockClear()
    resetStorageAdmissionPolicyCacheForTests()
    if (savedPolicyPath === undefined) {
      delete process.env[STORAGE_ADMISSION_POLICY_PATH_ENV]
    } else {
      process.env[STORAGE_ADMISSION_POLICY_PATH_ENV] = savedPolicyPath
    }
    if (savedEnforced === undefined) {
      delete process.env[STORAGE_ADMISSION_ENFORCED_ENV]
    } else {
      process.env[STORAGE_ADMISSION_ENFORCED_ENV] = savedEnforced
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function setupReceiverPolicy(): { dir: string; counterPath: string } {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-daemon-intent-')))
    tempDirs.push(dir)
    const counterPath = join(dir, 'helper-calls.log')
    const helperPath = join(dir, 'deny-helper.sh')
    writeFileSync(
      helperPath,
      `#!/bin/sh\necho call >> ${JSON.stringify(counterPath)}\nexit 75\n`,
      'utf8'
    )
    chmodSync(helperPath, 0o755)
    const policyPath = join(dir, 'policy.json')
    const policy: StorageAdmissionHostPolicy = {
      schemaVersion: 1,
      enabled: true,
      deadlineMs: 2_000,
      allowControlRecoveryBypass: true,
      adapter: {
        kind: 'helper',
        executable: helperPath,
        args: []
      }
    }
    writeFileSync(policyPath, JSON.stringify(policy), 'utf8')
    chmodSync(policyPath, 0o600)
    process.env[STORAGE_ADMISSION_POLICY_PATH_ENV] = policyPath
    process.env[STORAGE_ADMISSION_ENFORCED_ENV] = '1'
    resetStorageAdmissionPolicyCacheForTests()
    return { dir, counterPath }
  }

  it('denies managed plain-shell workspace through DaemonTerminalAdmission -> spawnAndPublishSession -> createPtySubprocess', async () => {
    const { dir, counterPath } = setupReceiverPolicy()
    const admission = createHarness(sessions)

    await expect(
      admission.createOrAttach(
        'client-1',
        makeRequest('managed-plain', dir, {
          isManagedWorkspace: true
        })
      )
    ).rejects.toThrow(/storage_admission_denied/)

    expect(readHelperCalls(counterPath)).toBe(1)
    expect(nativeSpawnSpy).not.toHaveBeenCalled()
  })

  it('denies restore/resume launches whether carried by spawnIntent or isResumeOrRestore', async () => {
    const { dir, counterPath } = setupReceiverPolicy()
    const admission = createHarness(sessions)

    await expect(
      admission.createOrAttach(
        'client-1',
        makeRequest('restore-intent', dir, {
          spawnIntent: 'automatic-restore'
        })
      )
    ).rejects.toThrow(/storage_admission_denied/)
    expect(readHelperCalls(counterPath)).toBe(1)
    expect(nativeSpawnSpy).not.toHaveBeenCalled()

    await expect(
      admission.createOrAttach(
        'client-1',
        makeRequest('restore-flag', dir, {
          isResumeOrRestore: true
        })
      )
    ).rejects.toThrow(/storage_admission_denied/)
    expect(readHelperCalls(counterPath)).toBe(2)
    expect(nativeSpawnSpy).not.toHaveBeenCalled()
  })

  it('defaults missing launch intent to managed-workspace and denies', async () => {
    const { dir, counterPath } = setupReceiverPolicy()
    const admission = createHarness(sessions)

    await expect(
      admission.createOrAttach('client-1', makeRequest('missing-intent', dir))
    ).rejects.toThrow(/storage_admission_denied/)

    expect(readHelperCalls(counterPath)).toBe(1)
    expect(nativeSpawnSpy).not.toHaveBeenCalled()
  })

  it('strips trustedRecoveryShell when combined with managed or restore intent', async () => {
    const { dir, counterPath } = setupReceiverPolicy()
    const admission = createHarness(sessions)

    await expect(
      admission.createOrAttach(
        'client-1',
        makeRequest('conflicting-managed', dir, {
          trustedRecoveryShell: true,
          isManagedWorkspace: true
        })
      )
    ).rejects.toThrow(/storage_admission_denied/)
    expect(readHelperCalls(counterPath)).toBe(1)
    expect(nativeSpawnSpy).not.toHaveBeenCalled()

    await expect(
      admission.createOrAttach(
        'client-1',
        makeRequest('conflicting-restore', dir, {
          trustedRecoveryShell: true,
          spawnIntent: 'user-resume'
        })
      )
    ).rejects.toThrow(/storage_admission_denied/)
    expect(readHelperCalls(counterPath)).toBe(2)
    expect(nativeSpawnSpy).not.toHaveBeenCalled()
  })

  it('bypasses denying helper only for genuine plain recovery shell', async () => {
    const { dir, counterPath } = setupReceiverPolicy()
    const admission = createHarness(sessions)

    const result = (await admission.createOrAttach(
      'client-1',
      makeRequest('genuine-recovery', dir, {
        trustedRecoveryShell: true
      })
    )) as { isNew: boolean; pid: number }

    expect(result.isNew).toBe(true)
    expect(result.pid).toBe(4242)
    expect(readHelperCalls(counterPath)).toBe(0)
    expect(nativeSpawnSpy).toHaveBeenCalledTimes(1)
  })
})
