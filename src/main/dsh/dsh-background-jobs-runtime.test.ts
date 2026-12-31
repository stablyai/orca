import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { DSH_JOB_SETTLED_METHOD } from '#shared/dsh-background-job-state'
import {
  parseDshCompletionNoticeText,
  parseDshJobKillResult,
  parseDshShellBackgroundStart
} from '#shared/dsh-background-jobs'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkStopAcknowledgement } from '#shared/agent-status/child-work/agent-child-work-stop-targets'
import { DSH_ACP_DIALECT } from '../acp/acp-dialects/dsh-dialect'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { AcpStructuredLane } from '../acp/journal/acp-structured-lane'
import { probeAcpChildStops, stopAcpChildren } from '../acp/turns/acp-structured-child-stop'
import type { AcpBackgroundTaskStopBridge } from '../acp/launch/acp-instructions'
import { acpSpawnedChildFields } from '../acp/session/children/acp-structured-child'
import { acpRelayLaunchIdentity, splitBridgeDirNote } from '../acp/process/acp-kept-agent'
import { createDshJobKillBridge, dshBridgeEventsPath } from './dsh-job-kill-bridge'
import { createDshBackgroundJobObserver } from './dsh-background-job-observer'
import { createDshTranscriptBackgroundTaskTracker } from './dsh-transcript-background-tasks'
import { DSH_LAUNCH_SPEC } from './dsh-acp-launch-spec'
import { pathToFileURL } from 'node:url'
import { agentChildWorkLiveness } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import { foldAgentLeadStatus } from '#shared/agent-status/lifecycle/agent-lead-status-fold'

const tempFolders: string[] = []
afterEach(() => {
  tempFolders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempFolders.push(dir)
  return dir
}

function createNoopSink() {
  return {
    tryAppendTransition: (transition: { onPublished?: () => void }): { accepted: true } => {
      transition.onPublished?.()
      return { accepted: true }
    },
    written: (): Promise<{ ok: true }> => Promise.resolve({ ok: true })
  }
}

function createSilentLogger() {
  return {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {}
  }
}

describe('DSH background job stop control, live observer, and teardown', () => {
  it('probes bridge fallback when _dsh/job/kill RPC is absent, stops via bridge, and refuses fake stops on failure or dead process', async () => {
    const providerSessionId = 'dsh-sess-stop'
    const evidence: AgentChildWorkEvidence[] = []
    let stops = { subagents: false, backgroundTasks: false }
    const lane = new AcpStructuredLane({
      sink: createNoopSink(),
      sessionId: 'chat-1',
      agent: 'dsh',
      agentName: 'DeepSeek Harness',
      generation: 'gen-1',
      providerSessionId,
      dialect: DSH_ACP_DIALECT,
      logger: createSilentLogger(),
      onInputAccepted: () => {},
      onFailed: () => {},
      childStops: () => stops,
      onChildWorkEvidence: (items) => evidence.push(...items)
    })

    let exited = false
    const rpcCalls: { method: string; params: unknown }[] = []
    let rpcSupportsKill = false
    const connection = {
      kept: null,
      get exited() {
        return exited
      },
      closed: false,
      closeSession: async () => ({}),
      requestExtension: async (method: string, params: unknown) => {
        rpcCalls.push({ method, params })
        if (!rpcSupportsKill) {
          throw new AcpAgentError(-32601, 'Method not found')
        }
        return { result: { jobId: 'bash-rpc', outcome: 'killed' } }
      }
    }

    const bridgeCalls: { sessionId: string; taskId: string }[] = []
    let bridgeOutcome: 'requested' | 'killed' | 'gone' | 'refused' = 'requested'
    const bridge: AcpBackgroundTaskStopBridge = {
      probe: async () => true,
      stop: async ({ sessionId, taskId }) => {
        bridgeCalls.push({ sessionId, taskId })
        return bridgeOutcome
      }
    }

    const initialized = { protocolVersion: 1, agentCapabilities: {} }
    const probedBridge = await probeAcpChildStops(
      connection,
      DSH_ACP_DIALECT,
      initialized,
      false,
      bridge
    )
    expect(probedBridge).toEqual({
      subagents: false,
      backgroundTasks: true,
      backgroundTaskBridge: true
    })
    stops = probedBridge

    const commandLiveChanges: boolean[] = []
    lane.onBackgroundCommandsChanged = (live) => commandLiveChanges.push(live)

    // Register a running DSH background job so stopAcpChildren can settle it.
    lane.translator.openPrompt('m1', 10)
    lane.apply(
      lane.translator.notification(
        'session/update',
        {
          sessionId: providerSessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_1',
            title: 'bash',
            kind: 'other',
            status: 'in_progress',
            rawInput: { command: 'sleep 60', description: 'Wait job', run_in_background: true }
          }
        },
        100
      )
    )
    lane.apply(
      lane.translator.notification(
        'session/update',
        {
          sessionId: providerSessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_1',
            status: 'completed',
            content: [
              { type: 'content', content: { type: 'text', text: 'started background job bash-1' } }
            ]
          }
        },
        101
      )
    )
    expect(lane.translator.backgroundTasks.runningIds).toEqual(['bash-1'])
    expect(commandLiveChanges).toEqual([true])

    const session = {
      fence: 7,
      spec: DSH_LAUNCH_SPEC,
      childStops: probedBridge,
      backgroundTaskStop: bridge,
      connection,
      lane
    }

    // Refused stop must report stillRunning and keep bash-1 running (never fake stopped).
    bridgeOutcome = 'refused'
    const acks: AgentChildWorkStopAcknowledgement[] = []
    await expect(
      stopAcpChildren(session, 7, ['acp-task:bash-1'], (ack) => acks.push(ack))
    ).resolves.toEqual({ cancelled: false, stillRunning: true })
    expect(lane.translator.backgroundTasks.runningIds).toEqual(['bash-1'])
    expect(commandLiveChanges).toEqual([true])
    expect(acks).toEqual([])

    // Requested stop keeps bash-1 running with no premature cancelled ack so real outcome settles it.
    bridgeOutcome = 'requested'
    await expect(
      stopAcpChildren(session, 7, ['acp-task:bash-1'], (ack) => acks.push(ack))
    ).resolves.toEqual({ cancelled: true })
    expect(lane.translator.backgroundTasks.runningIds).toEqual(['bash-1'])
    expect(commandLiveChanges).toEqual([true])
    expect(acks).toEqual([])
    const settledAfterStopReq = lane.translator.notification(
      DSH_JOB_SETTLED_METHOD,
      {
        jobId: 'bash-1',
        status: 'completed',
        detail: 'exit code: 2',
        finishedAt: 250,
        knownOnly: true
      },
      250
    )
    lane.apply(settledAfterStopReq)
    expect(lane.translator.backgroundTasks.runningIds).toEqual([])
    expect(commandLiveChanges).toEqual([true, false])
    const settledBlocks = settledAfterStopReq.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'message'
        ? event.body.blocks.filter(isBackgroundTaskBlock)
        : []
    )
    expect(settledBlocks).toEqual([
      expect.objectContaining({ taskId: 'bash-1', state: 'blocked', settledAt: 250 })
    ])

    // Confirmed kill on a running job settles idle and emits cancelled acknowledgement.
    lane.apply(
      lane.translator.notification(
        'session/update',
        {
          sessionId: providerSessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_2',
            title: 'bash',
            kind: 'other',
            status: 'in_progress',
            rawInput: { command: 'sleep 90', description: 'Wait job 2', run_in_background: true }
          }
        },
        300
      )
    )
    lane.apply(
      lane.translator.notification(
        'session/update',
        {
          sessionId: providerSessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_2',
            status: 'completed',
            content: [
              { type: 'content', content: { type: 'text', text: 'started background job bash-2' } }
            ]
          }
        },
        301
      )
    )
    bridgeOutcome = 'killed'
    await expect(
      stopAcpChildren(session, 7, ['acp-task:bash-2'], (ack) => acks.push(ack))
    ).resolves.toEqual({ cancelled: true })
    expect(bridgeCalls).toEqual([
      { sessionId: providerSessionId, taskId: 'bash-1' },
      { sessionId: providerSessionId, taskId: 'bash-1' },
      { sessionId: providerSessionId, taskId: 'bash-2' }
    ])
    expect(lane.translator.backgroundTasks.runningIds).toEqual([])
    expect(acks).toEqual([{ taskId: 'acp-task:bash-2', outcome: 'cancelled' }])

    // Dead process must fail explicitly rather than faking stopped.
    exited = true
    await expect(stopAcpChildren(session, 7, ['acp-task:bash-1'])).rejects.toThrow(
      'ACP session is no longer running'
    )

    // When native _dsh/job/kill RPC is supported, probe selects RPC instead of bridge.
    exited = false
    rpcSupportsKill = true
    const probedRpc = await probeAcpChildStops(
      connection,
      DSH_ACP_DIALECT,
      initialized,
      false,
      bridge
    )
    expect(probedRpc).toEqual({ subagents: false, backgroundTasks: true })

    // Disposing the lane emits session-ended so dead sessions never stay in monitoring.
    lane.dispose()
    await Promise.resolve()
    expect(evidence.at(-1)).toMatchObject({ type: 'session-ended' })
  })

  it('tails DSH session.jsonl only after background activity and settles known jobs from job/settled and tool-jobs notices', async () => {
    const dir = makeTempDir('dsh-observer-')
    const logPath = join(dir, 'session.jsonl')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      logPath,
      `${JSON.stringify({ type: 'session', version: 4, id: 's1', cwd: dir, createdAt: 1 })}\n`,
      'utf8'
    )

    let resolveCalls = 0
    const emitted: { method: string; params: unknown }[] = []
    const observer = createDshBackgroundJobObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 's1',
        emit: (method, params) => emitted.push({ method, params }),
        now: () => 1_000,
        isParentTurnOpen: () => false
      },
      {
        pollMs: 15,
        quietMs: 5_000,
        resolveLogPath: async () => {
          resolveCalls += 1
          return logPath
        }
      }
    )

    try {
      // Ordinary foreground bash must NOT wake the observer.
      observer.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'fg_1',
        title: 'bash',
        rawInput: { command: 'ls' }
      })
      for (let tick = 0; tick < 6; tick += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      expect(resolveCalls).toBe(0)
      expect(emitted).toEqual([])

      // Starting a background bash job activates tailing.
      observer.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'bg_1',
        title: 'bash',
        rawInput: { command: './sync.sh', run_in_background: true }
      })

      appendFileSync(
        logPath,
        `${JSON.stringify({
          type: 'job/settled',
          seq: 2,
          time: 2_000,
          data: {
            jobId: 'bash-bg-1',
            owner: 's1',
            kind: 'bash',
            label: './sync.sh',
            startedAt: 1_000,
            finishedAt: 2_000,
            status: 'completed',
            cause: 'producer',
            producerReported: true,
            detail: 'exit code: 0'
          }
        })}\n${JSON.stringify({
          type: 'user/message',
          seq: 3,
          time: 2_050,
          data: {
            id: 'msg-notice-1',
            source: { kind: 'tool-jobs', form: 'notice', summary: 'bash ./sync.sh' },
            content: [
              {
                type: 'text',
                text: 'background job bash-bg-2 (bash: ./build.sh) finished [status: completed, exit code: 1]. Output:\ncompile failed'
              }
            ]
          }
        })}\n`,
        'utf8'
      )

      await vi.waitFor(() => expect(emitted).toHaveLength(2))
      expect(emitted).toEqual([
        {
          method: DSH_JOB_SETTLED_METHOD,
          params: expect.objectContaining({
            jobId: 'bash-bg-1',
            status: 'completed',
            detail: 'exit code: 0',
            knownOnly: true
          })
        },
        {
          method: DSH_JOB_SETTLED_METHOD,
          params: expect.objectContaining({
            jobId: 'bash-bg-2',
            status: 'failed',
            knownOnly: true
          })
        }
      ])

      // Verify knownOnly ignores attached foreground job/settled while settling tracked background jobs!
      const translator = new AcpTimelineTranslator({ sessionId: 's1', dialect: DSH_ACP_DIALECT })
      translator.openPrompt('p1', 10)
      translator.notification(
        'session/update',
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'bg_1',
            title: 'bash',
            status: 'in_progress',
            rawInput: { command: './sync.sh', run_in_background: true }
          }
        },
        100
      )
      translator.notification(
        'session/update',
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'bg_1',
            status: 'completed',
            content: [
              {
                type: 'content',
                content: { type: 'text', text: 'started background job bash-bg-1' }
              }
            ]
          }
        },
        101
      )
      // Unknown foreground job_settled is ignored because knownOnly is true.
      const unknownSettled = translator.notification(
        DSH_JOB_SETTLED_METHOD,
        { jobId: 'bash-attached-fg', status: 'completed', detail: 'exit code: 0', knownOnly: true },
        150
      )
      expect(unknownSettled).toEqual([])
      // Tracked bash-bg-1 settles cleanly via observer event!
      const knownSettled = translator.notification(emitted[0]!.method, emitted[0]!.params, 2_000)
      const blocks = knownSettled.flatMap((event) =>
        event.type === 'item.update' && event.body.kind === 'message'
          ? event.body.blocks.filter(isBackgroundTaskBlock)
          : []
      )
      expect(blocks).toEqual([
        expect.objectContaining({ taskId: 'bash-bg-1', state: 'done', settledAt: 2_000 })
      ])
    } finally {
      observer.dispose()
    }
  })

  it('handles foreground stdout spoofing, structured promotion, parens in notices, and non-terminal job_kill', () => {
    // Ordinary foreground stdout printing a promotion-like line must NOT create a background task.
    expect(
      parseDshShellBackgroundStart(
        'bash',
        { command: 'echo fake', run_in_background: false },
        '[still running after 30000ms; moved to background job bash-fake]',
        undefined,
        500
      )
    ).toBeNull()
    expect(
      parseDshShellBackgroundStart(
        'bash',
        { command: 'echo fake json' },
        JSON.stringify({ kind: 'promoted', jobId: 'bash-fake-json' }),
        undefined,
        500
      )
    ).toBeNull()

    // Provider-origin structured promotion metadata in rawOutput DOES create a background task.
    const promoted = parseDshShellBackgroundStart(
      'bash',
      { command: 'npm test', description: 'Run test suite' },
      'partial output',
      { kind: 'promoted', jobId: 'bash-promo-9' },
      500
    )
    expect(promoted).toEqual(
      expect.objectContaining({
        taskId: 'bash-promo-9',
        state: 'working',
        kind: 'command',
        label: 'Run test suite',
        startedAt: 500
      })
    )

    // Completion notices whose command contains ')' are parsed accurately.
    const parensNotice = parseDshCompletionNoticeText(
      'background job bash-1 (bash: node -e "f()") finished [status: completed]. No new output.',
      700
    )
    expect(parensNotice).toEqual(
      expect.objectContaining({
        taskId: 'bash-1',
        state: 'done',
        kind: 'command',
        fallbackLabel: 'node -e "f()"',
        settledAt: 700
      })
    )

    // Structured cancellation-requested keeps the job running (non-terminal).
    const requestedKill = parseDshJobKillResult(
      { job_id: 'bash-req', reason: 'Stop requested' },
      undefined,
      { outcome: 'cancellation-requested', job: { id: 'bash-req', status: 'stopping' } },
      800
    )
    expect(requestedKill).toEqual(
      expect.objectContaining({
        taskId: 'bash-req',
        state: 'working',
        knownOnly: true
      })
    )
    expect(requestedKill?.settledAt).toBeUndefined()

    const xmlNotice = parseDshCompletionNoticeText(
      '<task-notification><task-id>bash-xml-1</task-id><status>failed</status><exit-code>1</exit-code><result>boom</result><output-file>/tmp/out.log</output-file></task-notification>',
      900
    )
    expect(xmlNotice).toEqual(
      expect.objectContaining({
        taskId: 'bash-xml-1',
        state: 'blocked',
        outputFile: '/tmp/out.log',
        settledAt: 900
      })
    )
    expect(xmlNotice?.error).toContain('boom')

    const alreadyDone = parseDshJobKillResult(
      { job_id: 'bash-fin' },
      'job bash-fin had already finished [status: completed, exit code: 0]',
      undefined,
      1_200
    )
    expect(alreadyDone).toEqual(
      expect.objectContaining({ taskId: 'bash-fin', state: 'done', settledAt: 1_200 })
    )

    const alreadyFailed = parseDshJobKillResult(
      { job_id: 'bash-err' },
      'job bash-err had already finished [status: completed, exit code: 3]',
      undefined,
      1_201
    )
    expect(alreadyFailed).toEqual(
      expect.objectContaining({ taskId: 'bash-err', state: 'blocked', settledAt: 1_201 })
    )
  })

  it('keeps polling past quietMs while observeBackgroundCommands(true) is live, preserves split UTF-8, and honors pause mid-read', async () => {
    // 1. Silent 60s job outliving quietMs stays tracked via observeBackgroundCommands(true).
    const flushIo = async (): Promise<void> => {
      for (let tick = 0; tick < 8; tick += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const dir = makeTempDir('dsh-obs-silent-')
      const logPath = join(dir, 'session.jsonl')
      writeFileSync(
        logPath,
        `${JSON.stringify({ type: 'session', version: 4, id: 's-silent', cwd: dir, createdAt: 1 })}\n`,
        'utf8'
      )
      let clock = 1_000
      const emitted: { method: string; params: unknown }[] = []
      const observer = createDshBackgroundJobObserver(
        {
          launch: { args: [], env: {} },
          providerSessionId: 's-silent',
          emit: (method, params) => emitted.push({ method, params }),
          now: () => clock,
          isParentTurnOpen: () => false
        },
        {
          pollMs: 1_000,
          quietMs: 20_000,
          resolveLogPath: async () => logPath
        }
      )
      try {
        expect(observer.observeBackgroundCommands).toBeTypeOf('function')
        observer.observeBackgroundCommands?.(true)
        await vi.advanceTimersByTimeAsync(0)
        await flushIo()
        for (let step = 0; step < 60; step += 1) {
          clock += 1_000
          await vi.advanceTimersByTimeAsync(1_000)
          await flushIo()
        }
        appendFileSync(
          logPath,
          `${JSON.stringify({
            type: 'job/settled',
            seq: 2,
            time: 61_000,
            data: {
              jobId: 'bash-silent-60s',
              kind: 'bash',
              label: 'sleep 60',
              status: 'completed',
              detail: 'exit code: 0',
              startedAt: 1_000,
              finishedAt: 61_000
            }
          })}\n`,
          'utf8'
        )
        clock += 1_000
        await vi.advanceTimersByTimeAsync(1_000)
        await flushIo()
        expect(emitted).toEqual([
          {
            method: DSH_JOB_SETTLED_METHOD,
            params: expect.objectContaining({
              jobId: 'bash-silent-60s',
              status: 'completed',
              finishedAt: 61_000,
              knownOnly: true
            })
          }
        ])
      } finally {
        observer.dispose()
      }
    } finally {
      vi.useRealTimers()
    }

    // 2. Multibyte UTF-8 split across the 256 KiB chunk boundary AND across poll boundaries.
    const utf8Dir = makeTempDir('dsh-obs-utf8-')
    const utf8Log = join(utf8Dir, 'session.jsonl')
    const settledPrefix = `${JSON.stringify({
      type: 'job/settled',
      seq: 2,
      time: 2_000,
      data: {
        jobId: 'bash-utf8-chunk',
        kind: 'bash',
        label: 'PREFIX_PLACEHOLDER',
        status: 'completed',
        detail: 'exit code: 0',
        finishedAt: 2_000
      }
    })}\n`
    const labelStartOffset = Buffer.byteLength(settledPrefix.split('PREFIX_PLACEHOLDER')[0]!)
    const padLen = 256 * 1024 - 1 - labelStartOffset
    const paddedLine = settledPrefix.replace('PREFIX_PLACEHOLDER', `${'a'.repeat(padLen)}你好`)
    const lineBytes = Buffer.from(paddedLine, 'utf8')
    // Confirm the first byte of '你' (0xe4) lands at exact byte 262143 (splitting across 256 KiB).
    expect(lineBytes[256 * 1024 - 1]).toBe(0xe4)
    expect(lineBytes[256 * 1024]).toBe(0xbd)
    writeFileSync(utf8Log, lineBytes)

    const utf8Emitted: { method: string; params: unknown }[] = []
    let utf8NowCalls = 0
    const utf8Observer = createDshBackgroundJobObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 's-utf8',
        emit: (method, params) => utf8Emitted.push({ method, params }),
        now: () => {
          utf8NowCalls += 1
          return 1_000
        },
        isParentTurnOpen: () => true
      },
      { pollMs: 15, quietMs: 5_000, resolveLogPath: async () => utf8Log }
    )
    try {
      utf8Observer.observeUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'bg_utf8',
        title: 'bash',
        rawInput: { command: 'echo', run_in_background: true }
      })
      await vi.waitFor(() => expect(utf8Emitted.length).toBe(1))
      expect(utf8Emitted[0]!.params).toEqual(
        expect.objectContaining({
          jobId: 'bash-utf8-chunk',
          label: `${'a'.repeat(padLen)}你好`
        })
      )
      // Now split a 4-byte emoji ('🚀') mid-character across two separate poll writes.
      const emojiLine = Buffer.from(
        `${JSON.stringify({
          type: 'job/settled',
          seq: 3,
          time: 3_000,
          data: {
            jobId: 'bash-utf8-poll',
            kind: 'bash',
            label: 'deploy 🚀 ok',
            status: 'completed',
            detail: 'exit code: 0',
            finishedAt: 3_000
          }
        })}\n`,
        'utf8'
      )
      const splitAt = emojiLine.indexOf(Buffer.from('🚀', 'utf8')) + 2
      const pollsBeforeSplit = utf8NowCalls
      appendFileSync(utf8Log, emojiLine.subarray(0, splitAt))
      await vi.waitFor(() => expect(utf8NowCalls).toBeGreaterThan(pollsBeforeSplit))
      appendFileSync(utf8Log, emojiLine.subarray(splitAt))
      await vi.waitFor(() => expect(utf8Emitted.length).toBe(2))
      expect(utf8Emitted[1]!.params).toEqual(
        expect.objectContaining({
          jobId: 'bash-utf8-poll',
          label: 'deploy 🚀 ok'
        })
      )
    } finally {
      utf8Observer.dispose()
    }

    // 3. pause() mid-read (both while async open/resolve is pending and mid-buffer backpressure)
    // suppresses emissions until resume() flushes them cleanly.
    const pauseDir = makeTempDir('dsh-obs-pause-')
    const pauseLog = join(pauseDir, 'session.jsonl')
    writeFileSync(
      pauseLog,
      `${JSON.stringify({
        type: 'job/settled',
        seq: 2,
        time: 4_000,
        data: {
          jobId: 'bash-paused-1',
          kind: 'bash',
          label: 'paused job 1',
          status: 'completed',
          detail: 'exit code: 0',
          finishedAt: 4_000
        }
      })}\n${JSON.stringify({
        type: 'job/settled',
        seq: 3,
        time: 4_100,
        data: {
          jobId: 'bash-paused-2',
          kind: 'bash',
          label: 'paused job 2',
          status: 'completed',
          detail: 'exit code: 0',
          finishedAt: 4_100
        }
      })}\n`,
      'utf8'
    )
    const gate = Promise.withResolvers<string | null>()
    const pauseEmitted: { method: string; params: unknown }[] = []
    let pauseOnFirstEmit = false
    const pauseObserver = createDshBackgroundJobObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 's-pause',
        emit: (method, params) => {
          pauseEmitted.push({ method, params })
          if (pauseOnFirstEmit) {
            pauseOnFirstEmit = false
            pauseObserver.pause?.()
          }
        },
        now: () => 1_000,
        isParentTurnOpen: () => true
      },
      {
        pollMs: 15,
        quietMs: 5_000,
        resolveLogPath: () => gate.promise
      }
    )
    try {
      pauseObserver.observeBackgroundCommands?.(true)
      // Pause while resolveLogPath / file read is in flight.
      await new Promise<void>((resolve) => setImmediate(resolve))
      pauseObserver.pause?.()
      gate.resolve(pauseLog)
      await flushIo()
      expect(pauseEmitted).toEqual([])
      // Resuming reads the buffer; backpressure pausing on line 1 holds line 2 until next resume().
      pauseOnFirstEmit = true
      pauseObserver.resume?.()
      await vi.waitFor(() => expect(pauseEmitted.length).toBe(1))
      await flushIo()
      expect(pauseEmitted).toEqual([
        {
          method: DSH_JOB_SETTLED_METHOD,
          params: expect.objectContaining({ jobId: 'bash-paused-1' })
        }
      ])
      pauseObserver.resume?.()
      await vi.waitFor(() => expect(pauseEmitted.length).toBe(2))
      expect(pauseEmitted[1]!.params).toEqual(expect.objectContaining({ jobId: 'bash-paused-2' }))
    } finally {
      pauseObserver.dispose()
    }

    // 4. pause() mid-buffer with 300 (> 256) remaining settlements preserves EVERY settlement on resume().
    const bulkPauseDir = makeTempDir('dsh-obs-pause-300-')
    const bulkPauseLog = join(bulkPauseDir, 'session.jsonl')
    const bulkPauseLines: string[] = []
    for (let i = 0; i < 300; i += 1) {
      bulkPauseLines.push(
        JSON.stringify({
          type: 'job/settled',
          seq: i + 1,
          time: 5_000 + i,
          data: {
            jobId: `bash-p300-${i}`,
            kind: 'bash',
            label: `job ${i}`,
            status: 'completed',
            detail: 'exit code: 0',
            finishedAt: 5_000 + i
          }
        })
      )
    }
    writeFileSync(bulkPauseLog, `${bulkPauseLines.join('\n')}\n`, 'utf8')
    const bulkEmittedIds: string[] = []
    let pauseAfterFirstBulk = true
    const bulkPauseObserver = createDshBackgroundJobObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 's-pause-300',
        emit: (_method, params) => {
          const id =
            typeof params === 'object' && params !== null && 'jobId' in params
              ? String(params.jobId)
              : ''
          bulkEmittedIds.push(id)
          if (pauseAfterFirstBulk) {
            pauseAfterFirstBulk = false
            bulkPauseObserver.pause?.()
          }
        },
        now: () => 1_000,
        isParentTurnOpen: () => true
      },
      { pollMs: 15, quietMs: 5_000, resolveLogPath: async () => bulkPauseLog }
    )
    try {
      bulkPauseObserver.observeBackgroundCommands?.(true)
      await vi.waitFor(() => expect(bulkEmittedIds.length).toBe(1))
      await flushIo()
      expect(bulkEmittedIds).toEqual(['bash-p300-0'])
      bulkPauseObserver.resume?.()
      await vi.waitFor(() => expect(bulkEmittedIds.length).toBe(300))
      expect(bulkEmittedIds[0]).toBe('bash-p300-0')
      expect(bulkEmittedIds[1]).toBe('bash-p300-1')
      expect(bulkEmittedIds[299]).toBe('bash-p300-299')
    } finally {
      bulkPauseObserver.dispose()
    }
  })

  it('reconciles carried tasks written while detached on reopening=true across both seed and first-poll fallback paths', async () => {
    const flushIo = async (): Promise<void> => {
      for (let tick = 0; tick < 8; tick += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
    }
    const dir = makeTempDir('dsh-obs-reopen-')
    const logPath = join(dir, 'session.jsonl')
    writeFileSync(
      logPath,
      `${[
        JSON.stringify({ type: 'session', version: 4, id: 's-reopen', cwd: dir, createdAt: 1 }),
        JSON.stringify({
          type: 'job/settled',
          seq: 2,
          time: 1_500,
          data: {
            jobId: 'bash-old-unrelated',
            kind: 'bash',
            label: 'old cmd',
            status: 'completed',
            detail: 'exit code: 0',
            startedAt: 1_000,
            finishedAt: 1_500
          }
        }),
        JSON.stringify({
          type: 'job/settled',
          seq: 3,
          time: 2_500,
          data: {
            jobId: 'bash-carried-1',
            kind: 'bash',
            label: 'carried cmd',
            status: 'completed',
            detail: 'exit code: 0',
            startedAt: 2_000,
            finishedAt: 2_500
          }
        })
      ].join('\n')}\n`,
      'utf8'
    )

    // Path A: initial reopen seed finishes BEFORE observeBackgroundCommands(true) runs.
    const emittedSeed: { method: string; params: unknown }[] = []
    let carriedA: string[] = []
    const observerA = createDshBackgroundJobObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 's-reopen',
        emit: (method, params) => emittedSeed.push({ method, params }),
        now: () => 3_000,
        reopening: true,
        carriedBackgroundTaskIds: () => carriedA
      },
      { pollMs: 15, quietMs: 5_000, resolveLogPath: async () => logPath }
    )
    try {
      await flushIo()
      carriedA = ['bash-carried-1']
      observerA.observeBackgroundCommands?.(true)
      await vi.waitFor(() => expect(emittedSeed.length).toBe(1))
      expect(emittedSeed).toEqual([
        {
          method: DSH_JOB_SETTLED_METHOD,
          params: expect.objectContaining({
            jobId: 'bash-carried-1',
            status: 'completed',
            finishedAt: 2_500,
            knownOnly: true
          })
        }
      ])
    } finally {
      observerA.dispose()
    }

    // Path B: first-poll fallback (seed resolve is slow until after observeBackgroundCommands triggers poll).
    const gate = Promise.withResolvers<string | null>()
    let resolveCount = 0
    const emittedFallback: { method: string; params: unknown }[] = []
    const observerB = createDshBackgroundJobObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 's-reopen',
        emit: (method, params) => emittedFallback.push({ method, params }),
        now: () => 3_000,
        reopening: true,
        carriedBackgroundTaskIds: () => ['bash-carried-1']
      },
      {
        pollMs: 15,
        quietMs: 5_000,
        resolveLogPath: () => {
          resolveCount += 1
          return resolveCount === 1 ? gate.promise : Promise.resolve(logPath)
        }
      }
    )
    try {
      observerB.observeBackgroundCommands?.(true)
      await vi.waitFor(() => expect(emittedFallback.length).toBe(1))
      expect(emittedFallback).toEqual([
        {
          method: DSH_JOB_SETTLED_METHOD,
          params: expect.objectContaining({
            jobId: 'bash-carried-1',
            status: 'completed',
            finishedAt: 2_500,
            knownOnly: true
          })
        }
      ])
      gate.resolve(logPath)
      await flushIo()
      // Unrelated historical job must never be emitted.
      expect(emittedFallback.length).toBe(1)
    } finally {
      observerB.dispose()
    }
  })

  it('surfaces timeout-promoted foreground jobs via structured plugin detached events on adapter tool_call_update without rawOutput', async () => {
    const dir = makeTempDir('dsh-promo-live-')
    const sessionLog = join(dir, 'session.jsonl')
    writeFileSync(
      sessionLog,
      `${JSON.stringify({ type: 'session', version: 4, id: 's-promo-live', cwd: dir, createdAt: 1 })}\n`,
      'utf8'
    )
    const unused = async (): Promise<string> => {
      throw new Error('unused')
    }
    const launched = await DSH_LAUNCH_SPEC.instructions?.launch({
      text: '',
      fullAccess: false,
      file: unused,
      folder: unused,
      emptyFolder: async () => dir,
      env: {},
      cwd: dir,
      version: null
    })
    expect(launched?.backgroundTaskStop).toBeDefined()
    const plugin = await import(pathToFileURL(join(dir, 'orca-instructions.mjs')).href)

    const listeners: ((event: unknown) => void)[] = []
    const killedIds: string[] = []
    let disposer: (() => void) | undefined
    const jobCtx = {
      jobs: {
        kill: (id: string) => {
          killedIds.push(id)
          return 'requested'
        },
        events: {
          subscribe: (_filter: unknown, listener: (event: unknown) => void) => {
            listeners.push(listener)
            return () => {}
          }
        }
      },
      effect: (fn: () => () => void) => {
        disposer = fn()
      }
    }
    plugin.apply({
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }), overrideOf: () => undefined },
      approval: { config: { policy: 'ask' }, overrideOf: () => undefined },
      on: () => () => {},
      get: () => undefined,
      provide: () => {},
      inject: (deps: string[], cb: (ctx: typeof jobCtx) => void) => {
        if (deps.includes('jobs')) {
          cb(jobCtx)
        }
      }
    })

    const evidence: AgentChildWorkEvidence[] = []
    const stops: { subagents: boolean; backgroundTasks: boolean; backgroundTaskBridge: true } = {
      subagents: false,
      backgroundTasks: true,
      backgroundTaskBridge: true
    }
    const lane = new AcpStructuredLane({
      sink: createNoopSink(),
      sessionId: 'chat-promo',
      agent: 'dsh',
      agentName: 'DeepSeek Harness',
      generation: 'gen-1',
      providerSessionId: 's-promo-live',
      dialect: DSH_ACP_DIALECT,
      logger: createSilentLogger(),
      onInputAccepted: () => {},
      onFailed: () => {},
      childStops: () => stops,
      onChildWorkEvidence: (items) => evidence.push(...items)
    })

    const observer = createDshBackgroundJobObserver(
      {
        launch: { args: [], env: {}, backgroundTaskStop: launched!.backgroundTaskStop },
        providerSessionId: 's-promo-live',
        emit: (method, params) => {
          lane.apply(lane.translator.notification(method, params, 30_100))
        },
        now: () => 30_100,
        isParentTurnOpen: () => lane.openTurnId !== null
      },
      { pollMs: 15, quietMs: 5_000, resolveLogPath: async () => sessionLog }
    )
    lane.onBackgroundCommandsChanged = observer.observeBackgroundCommands

    try {
      lane.translator.openPrompt('m1', 100)
      const toolCall = {
        sessionUpdate: 'tool_call',
        toolCallId: 'call_fg_promo',
        title: 'bash',
        kind: 'other',
        status: 'in_progress',
        rawInput: { command: 'sleep 60', description: 'Long sleep' }
      }
      lane.apply(
        lane.translator.notification(
          'session/update',
          { sessionId: 's-promo-live', update: toolCall },
          1_000
        )
      )
      observer.observeUpdate(toolCall)

      // Foreign session detached event must be ignored; matching session detached event must create live card.
      for (const listener of listeners) {
        listener({
          type: 'detached',
          job: {
            id: 'bash-foreign-promo',
            owner: 'other-session',
            kind: 'bash',
            label: 'sleep 60',
            status: 'running',
            startedAt: 1_000,
            output: { total: 0, earliest: 0 }
          }
        })
        listener({
          type: 'detached',
          job: {
            id: 'bash-promo-live',
            owner: 's-promo-live',
            kind: 'bash',
            label: 'sleep 60',
            description: 'Long sleep',
            status: 'running',
            startedAt: 1_000,
            output: { total: 10, earliest: 0, spillPaths: ['/tmp/promo-live.log'] }
          }
        })
      }

      // Adapter-shaped tool_call_update WITHOUT rawOutput.
      const toolResult = {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_fg_promo',
        status: 'completed',
        content: [
          {
            type: 'content',
            content: {
              type: 'text',
              text: 'partial\n[still running after 30000ms; moved to background job bash-promo-live]'
            }
          }
        ]
      }
      lane.apply(
        lane.translator.notification(
          'session/update',
          { sessionId: 's-promo-live', update: toolResult },
          30_050
        )
      )
      observer.observeUpdate(toolResult)

      await vi.waitFor(() =>
        expect(lane.translator.backgroundTasks.runningIds).toEqual(['bash-promo-live'])
      )
      expect(dshBridgeEventsPath(dir)).toContain('events.jsonl')
      lane.apply(lane.translator.promptResult('m1', { stopReason: 'end_turn' }, 30_200))
      const liveChildren = evidence.filter((e) => e.type === 'live').map((e) => e.child)
      expect(liveChildren).toContainEqual(
        expect.objectContaining({
          handle: { idKind: 'task_id', id: 'acp-task:bash-promo-live' },
          kind: 'command',
          state: 'working',
          stoppable: true
        })
      )
      expect(
        foldAgentLeadStatus({
          leadState: 'done',
          childWorkLiveness: agentChildWorkLiveness(liveChildren)
        })
      ).toEqual({
        stateName: 'working',
        workingMode: 'monitoring'
      })

      // Stop works immediately through the kill bridge for the promoted job.
      const connection = {
        kept: null,
        exited: false,
        closed: false,
        closeSession: async () => ({}),
        requestExtension: async () => {
          throw new AcpAgentError(-32601, 'Method not found')
        }
      }
      await expect(
        stopAcpChildren(
          {
            fence: 1,
            spec: DSH_LAUNCH_SPEC,
            childStops: stops,
            backgroundTaskStop: launched!.backgroundTaskStop,
            connection,
            lane
          },
          1,
          ['acp-task:bash-promo-live']
        )
      ).resolves.toEqual({ cancelled: true })
      expect(killedIds).toEqual(['bash-promo-live'])
    } finally {
      observer.dispose()
      lane.dispose()
      disposer?.()
      await launched?.release?.()
    }
  })

  it('preserves requested kill outcome across transient writeResponse failures and suppresses unhandled rejections on persistent failures', async () => {
    const dir = makeTempDir('dsh-kill-writefail-')
    const unused = async (): Promise<string> => {
      throw new Error('unused')
    }
    const launched = await DSH_LAUNCH_SPEC.instructions?.launch({
      text: '',
      fullAccess: false,
      file: unused,
      folder: unused,
      emptyFolder: async () => dir,
      env: {},
      cwd: dir,
      version: null
    })
    const plugin = await import(pathToFileURL(join(dir, 'orca-instructions.mjs')).href)

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    let disposer: (() => void) | undefined
    let writeAttempts = 0
    let failMode: 'once' | 'always' = 'once'
    const realFsPromises = await import('node:fs/promises')
    const realFs = await import('node:fs')

    try {
      const listeners: ((event: unknown) => void)[] = []
      const jobCtx = {
        jobs: {
          kill: () => 'requested',
          events: {
            subscribe: (_filter: unknown, listener: (event: unknown) => void) => {
              listeners.push(listener)
              return () => {}
            }
          }
        },
        effect: (fn: () => () => void) => {
          disposer = fn()
        }
      }
      plugin.attachOrcaJobKillBridge(
        {
          inject: (deps: string[], cb: (ctx: typeof jobCtx) => void) => {
            if (deps.includes('jobs')) {
              cb(jobCtx)
            }
          }
        },
        {
          appendFileSync: realFs.appendFileSync,
          mkdirSync: realFs.mkdirSync,
          watch: realFs.watch,
          writeFileSync: realFs.writeFileSync,
          readdir: realFsPromises.readdir,
          readFile: realFsPromises.readFile,
          rename: realFsPromises.rename,
          unlink: realFsPromises.unlink,
          writeFile: async (...args: Parameters<typeof realFsPromises.writeFile>) => {
            writeAttempts += 1
            if (failMode === 'always' || (failMode === 'once' && writeAttempts === 1)) {
              throw new Error('simulated transient EBUSY')
            }
            return realFsPromises.writeFile(...args)
          }
        }
      )
      // Simulate an active registered job so both watcher and polling drain paths are exercised.
      for (const listener of listeners) {
        listener({ type: 'registered', job: { id: 'bash-wf-1', status: 'running' } })
      }

      // 1. Transient write failure after kill() returned 'requested' must retry and report 'requested' (NOT 'refused').
      await expect(
        launched!.backgroundTaskStop!.stop({ sessionId: 's-wf', taskId: 'bash-wf-1' })
      ).resolves.toBe('requested')
      expect(writeAttempts).toBeGreaterThanOrEqual(2)

      // 2. Persistent write failure must NOT leak unhandled promise rejections from watcher/poll drain().
      failMode = 'always'
      const attemptsBeforeAlwaysFail = writeAttempts
      await expect(
        createDshJobKillBridge(dir, 120).stop({ sessionId: 's-wf', taskId: 'bash-wf-2' })
      ).rejects.toThrow('Timed out stopping DSH background job bash-wf-2')
      await vi.waitFor(() =>
        expect(writeAttempts).toBeGreaterThanOrEqual(attemptsBeforeAlwaysFail + 3)
      )
      for (let tick = 0; tick < 4; tick += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve))
      }
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
      disposer?.()
      await launched?.release?.()
    }
  })

  it('restores the surviving DSH kill bridge directory across daemon-kept reattach and bounds transcript tool-call retention', async () => {
    // 1. Persisted bridgeDir survives reattach and enables Stop even when the fresh launch dir is gone.
    const originalDir = makeTempDir('dsh-kept-orig-')
    const freshDir = makeTempDir('dsh-kept-fresh-')
    mkdirSync(join(originalDir, 'job-kill'), { recursive: true })
    writeFileSync(join(originalDir, 'job-kill', 'ready'), '', 'utf8')
    const origBridge = createDshJobKillBridge(originalDir)
    const freshBridge = createDshJobKillBridge(freshDir)
    const identity = acpRelayLaunchIdentity(
      DSH_LAUNCH_SPEC,
      { fullAccess: false, toolsKey: 'tools-1', backgroundTaskStop: origBridge },
      'acct-1'
    )
    expect(identity.note).toContain(JSON.stringify(originalDir))
    // Bridge directory paths containing separator text (" bridge=") must round-trip intact.
    const trickyBridgeDir = '/tmp/profile bridge=x/sub bridge="quoted"/kill'
    const trickyIdentity = acpRelayLaunchIdentity(
      DSH_LAUNCH_SPEC,
      {
        fullAccess: false,
        toolsKey: 'tools-1',
        backgroundTaskStop: createDshJobKillBridge(trickyBridgeDir)
      },
      'acct-1'
    )
    expect(splitBridgeDirNote(trickyIdentity.note)).toEqual({
      note: 'ask tools=tools-1 account="acct-1"',
      bridgeDir: trickyBridgeDir
    })
    rmSync(freshDir, { recursive: true, force: true })

    const keptConnection = {
      kept: {
        agentExited: false,
        bridgeDir: originalDir
      },
      exited: false,
      closed: false,
      closeSession: async () => ({}),
      requestExtension: async () => {
        throw new AcpAgentError(-32601, 'Method not found')
      }
    }
    const restoredFields = acpSpawnedChildFields(
      { backgroundTaskStop: freshBridge },
      keptConnection.kept,
      DSH_LAUNCH_SPEC
    )
    expect(restoredFields.backgroundTaskStop).toBeDefined()
    const probedKept = await probeAcpChildStops(
      keptConnection,
      DSH_ACP_DIALECT,
      { protocolVersion: 1, agentCapabilities: {} },
      true,
      restoredFields.backgroundTaskStop
    )
    expect(probedKept).toEqual({
      subagents: false,
      backgroundTasks: true,
      backgroundTaskBridge: true
    })

    // 2. Transcript tracker ignores irrelevant tools, deletes matched success/error calls, and bounds unmatched calls.
    const tracker = createDshTranscriptBackgroundTaskTracker()
    const inserted: string[] = []
    const windowStub = {
      insert: (recordId: string) => {
        inserted.push(recordId)
      },
      updateInPlace: () => true
    }
    // Irrelevant tool (read_file) is never retained.
    tracker.onLine(
      JSON.stringify({
        type: 'tool/call',
        seq: 1,
        time: 10,
        data: { turn: 1, step: 1, callId: 'rf-1', name: 'read_file', arguments: '{"path":"a"}' }
      }),
      'f1',
      windowStub
    )
    tracker.onLine(
      JSON.stringify({
        type: 'tool/result',
        seq: 2,
        time: 11,
        data: {
          turn: 1,
          step: 1,
          message: {
            toolCallId: 'rf-1',
            isError: false,
            content: [{ type: 'text', text: 'started background job bash-nope' }]
          }
        }
      }),
      'f2',
      windowStub
    )
    expect(inserted).toEqual([])

    // Error tool result deletes its pending call so a later duplicate result cannot trigger a start.
    tracker.onLine(
      JSON.stringify({
        type: 'tool/call',
        seq: 3,
        time: 20,
        data: {
          turn: 1,
          step: 2,
          callId: 'err-1',
          name: 'bash',
          arguments: JSON.stringify({ command: 'bad', run_in_background: true })
        }
      }),
      'f3',
      windowStub
    )
    tracker.onLine(
      JSON.stringify({
        type: 'tool/result',
        seq: 4,
        time: 21,
        data: {
          turn: 1,
          step: 2,
          message: { toolCallId: 'err-1', isError: true, content: [{ type: 'text', text: 'err' }] }
        }
      }),
      'f4',
      windowStub
    )
    tracker.onLine(
      JSON.stringify({
        type: 'tool/result',
        seq: 5,
        time: 22,
        data: {
          turn: 1,
          step: 2,
          message: {
            toolCallId: 'err-1',
            isError: false,
            content: [{ type: 'text', text: 'started background job bash-dup-err' }]
          }
        }
      }),
      'f5',
      windowStub
    )
    expect(inserted).toEqual([])

    // Unmatched calls are bounded: pushing 100 unmatched bash calls evicts the oldest (u-0) while keeping newest (u-99).
    for (let i = 0; i < 100; i += 1) {
      tracker.onLine(
        JSON.stringify({
          type: 'tool/call',
          seq: 100 + i,
          time: 100 + i,
          data: {
            turn: 2,
            step: i,
            callId: `u-${i}`,
            name: 'bash',
            arguments: JSON.stringify({ command: `cmd ${i}`, run_in_background: true })
          }
        }),
        `u-${i}`,
        windowStub
      )
    }
    tracker.onLine(
      JSON.stringify({
        type: 'tool/result',
        seq: 201,
        time: 300,
        data: {
          turn: 2,
          step: 0,
          message: {
            toolCallId: 'u-0',
            isError: false,
            content: [{ type: 'text', text: 'started background job bash-evicted-0' }]
          }
        }
      }),
      'r-evicted',
      windowStub
    )
    tracker.onLine(
      JSON.stringify({
        type: 'tool/result',
        seq: 202,
        time: 301,
        data: {
          turn: 2,
          step: 99,
          message: {
            toolCallId: 'u-99',
            isError: false,
            content: [{ type: 'text', text: 'started background job bash-kept-99' }]
          }
        }
      }),
      'r-kept',
      windowStub
    )
    expect(inserted).toEqual(['background-task:bash-kept-99'])
  })
})
