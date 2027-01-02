import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { providerDiagnosticOf } from '#shared/agent-session/failures/agent-session-failure'
import { AgentSessionAcquisitionRefusal } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { providerExitObserved } from '../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { providerExecutableMissing } from '../provider-process/provider-executable-missing'
import * as supervisor from '../provider-process/provider-process-supervisor'
import * as claudeExitProof from './child-process/claude-agent-sdk-exit-proof'
import { openClaudeStreamJsonConnection } from './claude-stream-json-connection'
import { ClaudeAcquisitionRegistry } from './structured/claude-structured-session-state'
import { acquireClaudeSession } from './structured/lifecycle/claude-structured-session-acquisition'

// A local CLI that answers the SDK's controls and exits after writing the user's result.
const CLI = `
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { type, request_id } = JSON.parse(line)
    if (type === 'control_request') {
      console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response: {} } }))
    } else if (type === 'user') {
      const result = { type: 'result', subtype: 'success', result: 'finished', is_error: false }
      process.stdout.write(JSON.stringify(result) + '\\n', () => process.exit(0))
    }
  })
`

it('delivers a paused Claude result before exit retires the chat', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-claude-result-'))
  // The test runner can run without the native supervisor.
  const createSpec = supervisor.createProviderSpawnSpec
  const spawn = vi
    .spyOn(supervisor, 'createProviderSpawnSpec')
    .mockImplementationOnce((launch, env, platform, options) =>
      createSpec(launch, env, platform, { ...options, scriptOwner: true })
    )
  const received: string[] = []
  const childEnded = Promise.withResolvers<void>()
  try {
    const connection = await openClaudeStreamJsonConnection(
      {
        cwd,
        pathToClaudeCodeExecutable: process.execPath,
        prefixArgs: ['-e', CLI, '--'],
        env: { HOME: cwd, CLAUDE_CONFIG_DIR: cwd },
        options: {}
      },
      {
        onMessage: (message) => {
          if (message.type === 'result') {
            received.push(String(message.result))
          }
        },
        onFault: () => childEnded.resolve(),
        onExit: () => received.push('exit')
      }
    )
    try {
      await connection.initializationResult()
      // Hold the reader like a full journal, until the child has already exited.
      connection.pauseReading?.()
      await connection.send({
        type: 'user',
        message: { role: 'user', content: 'hello' },
        parent_tool_use_id: null,
        session_id: 'test'
      })
      await childEnded.promise
      connection.resumeReading?.()
      await connection.exited
      expect(received).toEqual(['finished', 'exit'])
    } finally {
      await connection.close()
    }
  } finally {
    spawn.mockRestore()
    await rm(cwd, { recursive: true, force: true })
  }
})

function createSyntheticChild(pid: number | undefined) {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const exitCode: number | null = null
  const signalCode: NodeJS.Signals | null = null
  const emitter = Object.assign(new EventEmitter(), {
    pid,
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr, null, null],
    killed: false,
    connected: false,
    exitCode,
    signalCode,
    kill: () => true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test child implements every ChildProcess member ManagedProviderProcess reads.
  return { child: emitter as unknown as ChildProcess, stdin, stdout, stderr }
}

function createSyntheticQuery(): NonNullable<Parameters<typeof openClaudeStreamJsonConnection>[3]> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test query implements the AsyncIterable and initializationResult surface openClaudeStreamJsonConnection reads.
  return (({
    options
  }: Parameters<NonNullable<Parameters<typeof openClaudeStreamJsonConnection>[3]>>[0]) => {
    const spawned = options?.spawnClaudeCodeProcess?.({
      command: options.pathToClaudeCodeExecutable ?? 'claude',
      args: [],
      cwd: options.cwd,
      env: options.env ?? {},
      signal: new AbortController().signal
    })
    const done = Promise.withResolvers<void>()
    spawned?.stdout.once('end', () => done.resolve())
    spawned?.stdout.once('close', () => done.resolve())
    // Drain synthetic stdout so stream EOF resolves readerDone without hitting the 2s drain cap.
    spawned?.stdout.resume()
    const initRejected = done.promise.then(() => {
      throw new Error('Query closed before response received')
    })
    void initRejected.catch(() => {})
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          await done.promise
          return { done: true as const, value: undefined }
        },
        return: async () => ({ done: true as const, value: undefined })
      }),
      initializationResult: () => initRejected
    }
  }) as unknown as NonNullable<Parameters<typeof openClaudeStreamJsonConnection>[3]>
}

function isolateSyntheticSpawn() {
  const createSpec = supervisor.createProviderSpawnSpec
  const spawn = vi
    .spyOn(supervisor, 'createProviderSpawnSpec')
    .mockImplementationOnce((launch, env, platform, options) =>
      createSpec(launch, env, platform, { ...options, scriptOwner: true })
    )
  // Isolate synthetic PIDs from OS process-tree teardown (including Windows tree termination).
  const reaper = vi.spyOn(claudeExitProof, 'createClaudeChildTreeReaper').mockReturnValue({
    capture: async () => {},
    refresh: async () => {},
    reap: async () => 'exited',
    treeVerdict: 'exited',
    forcedReapAttempted: false
  })
  return () => {
    reaper.mockRestore()
    spawn.mockRestore()
  }
}

it('upgrades a preliminary child error with drained stderr and exit status when exit arrives next', async () => {
  const restore = isolateSyntheticSpawn()
  const { child, stdout, stderr } = createSyntheticChild(4242)
  const observedExit = Promise.withResolvers<Error>()
  try {
    const connection = await openClaudeStreamJsonConnection(
      { cwd: tmpdir(), pathToClaudeCodeExecutable: '/usr/local/bin/claude', options: {} },
      { onExit: (error) => observedExit.resolve(error) },
      () => child,
      createSyntheticQuery()
    )
    child.emit('error', new Error('stream glitch'))
    expect(connection.closed).toBe(true)
    stderr.write('Permission denied (publickey)\n')
    stderr.end()
    stdout.end()
    child.emit('exit', 255, null)
    child.emit('close', 255, null)

    const [fromHandler, fromPromise] = await Promise.all([observedExit.promise, connection.exited])
    for (const error of [fromHandler, fromPromise]) {
      expect(providerDiagnosticOf(error)?.text).toContain('Permission denied (publickey)')
      expect(providerDiagnosticOf(error)?.text).toContain('(code 255)')
      expect(providerExitObserved(error)).toBe(true)
    }
  } finally {
    restore()
  }
})

it('settles a processless spawn ENOENT through connection.exited without marking observed provider exit', async () => {
  const { child, stdout, stderr } = createSyntheticChild(undefined)
  let exitCallbackFired = false
  const faulted = Promise.withResolvers<Error>()
  const connection = await openClaudeStreamJsonConnection(
    { cwd: tmpdir(), pathToClaudeCodeExecutable: '/missing/claude', options: {} },
    {
      onFault: (error) => faulted.resolve(error),
      onExit: () => {
        exitCallbackFired = true
      }
    },
    () => child,
    createSyntheticQuery()
  )
  child.emit(
    'error',
    Object.assign(new Error('spawn /missing/claude ENOENT'), {
      code: 'ENOENT',
      path: '/missing/claude'
    })
  )
  stdout.end()
  stderr.end()
  child.emit('close', null, null)

  await faulted.promise
  const settled = await Promise.race([connection.exited!, Promise.resolve('unsettled' as const)])
  expect(settled).not.toBe('unsettled')
  expect(providerExecutableMissing(settled)).toBe(true)
  expect(providerExitObserved(settled)).toBe(false)
  expect(exitCallbackFired).toBe(false)
})

it('waits for the in-flight exit diagnostic when stdin EPIPE fires during process identity read', async () => {
  const restore = isolateSyntheticSpawn()
  const { child, stdin, stdout, stderr } = createSyntheticChild(4242)
  const identityStarted = Promise.withResolvers<void>()
  const identityGate = Promise.withResolvers<number | null>()
  try {
    const acquiring = acquireClaudeSession({
      input: {
        attemptId: 'att-1',
        identity: {
          sessionId: 'session-epipe',
          workspaceId: 'ws-1',
          hostId: 'local',
          agent: 'claude',
          providerHandle: null
        },
        fence: 1,
        spawnToken: 'tok-1',
        launch: {
          location: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: 'ws-1',
            workspaceKind: 'git-worktree'
          },
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: tmpdir() },
          launchDirectory: tmpdir()
        }
      },
      deps: {
        resolveLaunch: async () => ({
          pathToClaudeCodeExecutable: '/usr/local/bin/ssh-claude',
          configuredProgram: 'ssh-claude',
          claudeConfigDir: '',
          providerSessionId: 'prov-1',
          continuesChain: false,
          cwd: tmpdir(),
          options: {},
          savedOptions: {},
          resumeLeafUuid: null,
          resumesTranscript: false,
          usesExternalAuth: false,
          cliFlag: async () => 'unsupported' as const
        }),
        openConnection: (launch, handlers) =>
          openClaudeStreamJsonConnection(
            launch,
            handlers,
            () => {
              queueMicrotask(() => child.emit('spawn'))
              return child
            },
            createSyntheticQuery()
          ),
        readProcessStartTime: () => {
          identityStarted.resolve()
          return identityGate.promise
        }
      },
      sessions: new Map(),
      acquisitions: new ClaudeAcquisitionRegistry(),
      exits: new Map(),
      callbacks: {
        publish: () => {},
        deliver: () => {},
        emit: () => {},
        recordExitEnding: () => {},
        handleExit: () => {},
        finishClose: () => {},
        settleExit: async () => {}
      }
    })

    const stage = await Promise.race([
      identityStarted.promise.then(() => 'identity' as const),
      acquiring.then(
        () => 'resolved-early' as const,
        (error: unknown) => error
      )
    ])
    if (stage !== 'identity') {
      throw stage instanceof Error
        ? stage
        : new Error(`acquire ended before identity: ${String(stage)}`)
    }
    stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    identityGate.resolve(12_345)
    queueMicrotask(() => {
      stderr.write('Permission denied (publickey)\n')
      stderr.end()
      stdout.end()
      child.emit('exit', 255, null)
      child.emit('close', 255, null)
    })

    const failure = await acquiring.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AgentSessionAcquisitionRefusal)
    if (!(failure instanceof AgentSessionAcquisitionRefusal)) {
      throw new Error('expected AgentSessionAcquisitionRefusal')
    }
    expect(failure.reason).toBe('agentCommandNotRunnable')
    expect(failure.message).toContain("'ssh-claude' exited")
    expect(failure.message).toContain('Permission denied (publickey)')
    expect(providerDiagnosticOf(failure)?.text).toContain('Permission denied (publickey)')
  } finally {
    restore()
  }
})
