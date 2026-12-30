import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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
import { createDshBackgroundJobObserver } from './dsh-background-job-observer'
import { DSH_LAUNCH_SPEC } from './dsh-acp-launch-spec'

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
    let bridgeOutcome: 'killed' | 'gone' | 'refused' = 'killed'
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
    expect(acks).toEqual([])

    // Confirmed kill stops bash-1, clears runningIds, and emits cancelled acknowledgement.
    bridgeOutcome = 'killed'
    await expect(
      stopAcpChildren(session, 7, ['acp-task:bash-1'], (ack) => acks.push(ack))
    ).resolves.toEqual({ cancelled: true })
    expect(bridgeCalls).toEqual([
      { sessionId: providerSessionId, taskId: 'bash-1' },
      { sessionId: providerSessionId, taskId: 'bash-1' }
    ])
    expect(lane.translator.backgroundTasks.runningIds).toEqual([])
    expect(acks).toEqual([{ taskId: 'acp-task:bash-1', outcome: 'cancelled' }])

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
      await new Promise((resolve) => setTimeout(resolve, 40))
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

      await new Promise((resolve) => setTimeout(resolve, 80))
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

  it('handles timeout-promoted foreground shells, XML task notifications, and job_kill already-finished outcomes', () => {
    const promoted = parseDshShellBackgroundStart(
      'bash',
      { command: 'npm test', description: 'Run test suite' },
      'partial output\n[still running after 30000ms; moved to background job bash-promo-9]',
      undefined,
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
})
