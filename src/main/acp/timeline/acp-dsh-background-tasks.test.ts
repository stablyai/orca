import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import { agentChildWorkLiveness } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import { foldAgentLeadStatus } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { lostLiveWorkJournalBody } from '../../native-chat/agent-session-journal/item-lifecycle/journal-subagent-liveness'
import { prepareDshImport } from '../../native-chat/agent-session-journal/history-import/journal-dsh-import'
import { JOURNAL_RUNNING_PREVIEW_LIMITS } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import { dshEncodedCwdBucket } from '../../dsh/dsh-transcript-import'
import { DSH_ACP_DIALECT } from '../acp-dialects/dsh-dialect'
import { GENERIC_ACP_DIALECT, type AcpDialect } from '../acp-dialects/acp-dialect'
import { AcpLiveChildWork } from '../journal/acp-live-child-work'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const SESSION = 'dsh-session-1'

const tempFolders: string[] = []
afterEach(() => {
  tempFolders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempFolders.push(dir)
  return dir
}

function createHarness(dialect: AcpDialect = DSH_ACP_DIALECT, backgroundTaskStop = false) {
  const translator = new AcpTimelineTranslator({ sessionId: SESSION, dialect })
  const childWork = new AcpLiveChildWork(
    () => ({ subagents: false, backgroundTasks: backgroundTaskStop }),
    (taskId) => translator.backgroundTasks.hidesFromChildWork(taskId)
  )
  const evidence: AgentChildWorkEvidence[] = []
  const liveChildren = new Map<string, Extract<AgentChildWorkEvidence, { type: 'live' }>['child']>()

  const recordEvidence = (items: AgentChildWorkEvidence[]) => {
    for (const item of items) {
      evidence.push(item)
      if (item.type === 'live') {
        liveChildren.set(item.child.handle.id, item.child)
      } else if (item.type === 'removed' || item.type === 'ended') {
        liveChildren.delete(item.handle.id)
      } else if (item.type === 'session-ended') {
        liveChildren.clear()
      }
    }
  }

  const apply = (events: ProviderTimelineEvent[], at: number) => {
    recordEvidence(childWork.subagents(translator.backgroundTasks.drainRemovals()))
    for (const event of events) {
      recordEvidence(childWork.tasks(event, at))
    }
    recordEvidence(childWork.subagents(translator.subagents.drainEvidence()))
    return events
  }

  const notify = (method: string, params: unknown, at: number) =>
    apply(translator.notification(method, params, at), at)

  const update = (body: Record<string, unknown>, at: number) =>
    notify('session/update', { sessionId: SESSION, update: body }, at)

  const blocks = (events: ProviderTimelineEvent[]) =>
    events.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'message'
        ? event.body.blocks.filter(isBackgroundTaskBlock)
        : []
    )

  const callTool = (
    toolCallId: string,
    title: string,
    rawInput: Record<string, unknown>,
    result: {
      status?: 'completed' | 'failed'
      text?: string
      rawOutput?: unknown
    },
    at: number
  ) => {
    update(
      {
        sessionUpdate: 'tool_call',
        toolCallId,
        title,
        kind: 'other',
        status: 'in_progress',
        rawInput
      },
      at
    )
    return update(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: result.status ?? 'completed',
        ...(result.text === undefined
          ? {}
          : { content: [{ type: 'content', content: { type: 'text', text: result.text } }] }),
        ...(result.rawOutput === undefined ? {} : { rawOutput: result.rawOutput })
      },
      at + 1
    )
  }

  const parentStatusAtRest = () =>
    foldAgentLeadStatus({
      leadState: 'done',
      childWorkLiveness: agentChildWorkLiveness([...liveChildren.values()])
    })

  return {
    translator,
    childWork,
    evidence,
    liveChildren,
    apply,
    notify,
    update,
    blocks,
    callTool,
    parentStatusAtRest
  }
}

describe('DeepSeek Harness (dsh) native background tasks', () => {
  it('tracks bash and pwsh run_in_background jobs, enters monitoring after end_turn, and clears monitoring when settled', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)

    const bashStart = h.callTool(
      'call_bash_bg',
      'bash',
      {
        command: './sync.sh --all',
        description: 'Run sync script',
        run_in_background: true
      },
      { text: 'started background job bash-9f72a1c0' },
      100
    )
    expect(h.blocks(bashStart)).toEqual([
      expect.objectContaining({
        type: 'background-task',
        taskId: 'bash-9f72a1c0',
        kind: 'command',
        label: 'Run sync script',
        state: 'working',
        parentToolUseId: 'call_bash_bg',
        startedAt: 101
      })
    ])

    const pwshStart = h.callTool(
      'call_pwsh_bg',
      'pwsh',
      {
        command: 'Get-Process | Out-File procs.txt',
        run_in_background: true
      },
      {
        rawOutput: {
          kind: 'background',
          jobId: 'pwsh-12ab34cd',
          outputFile: 'C:\\temp\\pwsh.log'
        },
        text: 'started background job pwsh-12ab34cd'
      },
      200
    )
    expect(h.blocks(pwshStart)).toEqual([
      expect.objectContaining({
        taskId: 'pwsh-12ab34cd',
        kind: 'command',
        label: 'Get-Process | Out-File procs.txt',
        state: 'working',
        parentToolUseId: 'call_pwsh_bg',
        outputFile: 'C:\\temp\\pwsh.log',
        startedAt: 201
      })
    ])

    // Parent turn completes while jobs are still running -> parent stays in monitoring state.
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 300), 300)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['bash-9f72a1c0', 'pwsh-12ab34cd'])
    expect(h.parentStatusAtRest()).toEqual({ stateName: 'working', workingMode: 'monitoring' })

    // Live job_output poll keeps task running, preserves startedAt, captures output & spill path.
    const poll = h.callTool(
      'call_out_1',
      'job_output',
      { job_id: 'bash-9f72a1c0' },
      {
        text: 'synced 42/100\n[some output was dropped from memory; full output: /tmp/dsh-sync.log]\n[status: running]'
      },
      1_000
    )
    expect(h.blocks(poll)).toEqual([
      expect.objectContaining({
        taskId: 'bash-9f72a1c0',
        state: 'working',
        label: 'Run sync script',
        startedAt: 101,
        outputFile: '/tmp/dsh-sync.log'
      })
    ])
    expect(h.parentStatusAtRest()).toEqual({ stateName: 'working', workingMode: 'monitoring' })

    // First job finishes with exit code 0 -> done; second job still holds monitoring.
    const bashDone = h.callTool(
      'call_out_2',
      'job_output',
      { job_id: 'bash-9f72a1c0', wait: true },
      { text: 'all 100 synced\n[status: completed, exit code: 0]' },
      2_000
    )
    expect(h.blocks(bashDone)).toEqual([
      expect.objectContaining({
        taskId: 'bash-9f72a1c0',
        state: 'done',
        startedAt: 101,
        settledAt: 2_001,
        summary: 'all 100 synced'
      })
    ])
    expect(h.parentStatusAtRest()).toEqual({ stateName: 'working', workingMode: 'monitoring' })

    // Second job fails with DSH's non-zero exit format (`completed, exit code: 2`) -> blocked & monitoring clears.
    const pwshFail = h.callTool(
      'call_out_3',
      'job_output',
      { job_id: 'pwsh-12ab34cd' },
      { text: 'Access denied\n[status: completed, exit code: 2]' },
      3_000
    )
    expect(h.blocks(pwshFail)).toEqual([
      expect.objectContaining({
        taskId: 'pwsh-12ab34cd',
        state: 'blocked',
        startedAt: 201,
        settledAt: 3_001
      })
    ])
    expect(h.blocks(pwshFail)[0]?.error).toContain('exit code: 2')
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.parentStatusAtRest()).toEqual({ stateName: 'done' })
  })

  it('ignores foreground bash/pwsh calls and failed background starts, and isolates non-dsh dialects', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)

    // Foreground bash echoing text that mimics the background receipt must NOT create a task.
    expect(
      h.blocks(
        h.callTool(
          'call_fg_1',
          'bash',
          { command: 'echo "started background job bash-fake"' },
          { text: 'started background job bash-fake' },
          100
        )
      )
    ).toEqual([])

    // Explicit run_in_background: false must NOT create a task.
    expect(
      h.blocks(
        h.callTool(
          'call_fg_2',
          'pwsh',
          { command: 'Write-Output hi', run_in_background: false },
          { text: 'started background job pwsh-fake' },
          200
        )
      )
    ).toEqual([])

    // Failed background launch must NOT create a task.
    expect(
      h.blocks(
        h.callTool(
          'call_fail_bg',
          'bash',
          { command: 'sleep 10', run_in_background: true },
          { status: 'failed', text: 'background job limit reached for this owner' },
          300
        )
      )
    ).toEqual([])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.parentStatusAtRest()).toEqual({ stateName: 'done' })

    // Non-DSH ACP dialect must remain completely unaffected by DSH tool shapes.
    const generic = createHarness(GENERIC_ACP_DIALECT)
    generic.translator.openPrompt('msg-1', 10)
    expect(
      generic.blocks(
        generic.callTool(
          'call_other',
          'bash',
          { command: 'sleep 60', run_in_background: true },
          { text: 'started background job bash-other' },
          100
        )
      )
    ).toEqual([])
  })

  it('reconciles job_list, job_kill success/failure, and completion notifications without job_output', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)

    h.callTool(
      'call_start_1',
      'bash',
      { command: 'npm run watch', description: 'Watch build', run_in_background: true },
      { text: 'started background job bash-111' },
      100
    )

    // job_list discovers bash-222 and preserves bash-111 description and startedAt.
    const listed = h.callTool(
      'call_list_1',
      'job_list',
      {},
      {
        text: [
          'bash-111 [bash] running — npm run watch',
          'bash-222 [bash] running — ./worker.sh',
          'bash-333 [bash] failed — broken.sh'
        ].join('\n')
      },
      200
    )
    expect(h.blocks(listed)).toEqual([
      expect.objectContaining({
        taskId: 'bash-111',
        state: 'working',
        label: 'Watch build',
        startedAt: 101
      }),
      expect.objectContaining({
        taskId: 'bash-222',
        state: 'working',
        label: './worker.sh',
        startedAt: 201
      }),
      expect.objectContaining({
        taskId: 'bash-333',
        state: 'blocked',
        label: 'broken.sh',
        settledAt: 201
      })
    ])

    // Failed job_kill must NOT fake stopped.
    expect(
      h.blocks(
        h.callTool(
          'call_kill_fail',
          'job_kill',
          { job_id: 'bash-111' },
          { status: 'failed', text: 'permission denied' },
          300
        )
      )
    ).toEqual([])
    expect(h.translator.backgroundTasks.runningIds).toContain('bash-111')

    // Successful job_kill marks bash-111 stopped (idle).
    const killed = h.callTool(
      'call_kill_ok',
      'job_kill',
      { job_id: 'bash-111', reason: 'no longer needed' },
      { text: 'requested cancellation of job bash-111' },
      400
    )
    expect(h.blocks(killed)).toEqual([
      expect.objectContaining({
        taskId: 'bash-111',
        state: 'idle',
        settledAt: 401
      })
    ])

    // Completion notification settles bash-222 directly without job_output!
    const noticed = h.update(
      {
        sessionUpdate: 'user_message_chunk',
        content: {
          type: 'text',
          text: 'background job bash-222 (bash: ./worker.sh) finished [status: completed, exit code: 0]. Output:\nworker ok'
        }
      },
      500
    )
    expect(h.blocks(noticed)).toEqual([
      expect.objectContaining({
        taskId: 'bash-222',
        state: 'done',
        settledAt: 500,
        summary: 'worker ok'
      })
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.parentStatusAtRest()).toEqual({ stateName: 'done' })

    // Reactive wake turn opens cleanly after end_turn and ordinary open calls do not synthesize fake tasks.
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 550), 550)
    const wake = h.update(
      {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'wake-msg-1',
        content: { type: 'text', text: 'Worker finished cleanly.' }
      },
      600
    )
    expect(
      wake.some(
        (event) => event.type === 'turn.open' && (event.turn?.startsWith('agent:') ?? false)
      )
    ).toBe(true)
    h.apply(h.translator.endAgentTurn(650), 650)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })

  it('settles lingering running jobs cleanly on process exit/teardown and hydrates settled/unverifiable jobs on journal import', async () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    const started = h.callTool(
      'call_hang',
      'bash',
      { command: 'sleep 999', description: 'Long sleep', run_in_background: true },
      { text: 'started background job bash-hang' },
      100
    )
    const liveEvent = started.find(
      (event) => event.type === 'item.update' && event.body.kind === 'message'
    )
    expect(liveEvent).toBeDefined()
    if (liveEvent && liveEvent.type === 'item.update') {
      const settledBody = lostLiveWorkJournalBody(liveEvent.body, 500)
      expect(settledBody?.kind).toBe('message')
      if (settledBody?.kind === 'message') {
        expect(settledBody.blocks.filter(isBackgroundTaskBlock)).toEqual([
          expect.objectContaining({ taskId: 'bash-hang', state: 'unverifiable' })
        ])
      }
    }

    // Journal import hydration from a DSH session.jsonl projects settled jobs and marks dead running ones unverifiable.
    const root = makeTempDir('dsh-import-jobs-')
    const cwd = join(root, 'workspace')
    const sessionId = 'sess-jobs-1'
    const bucket = dshEncodedCwdBucket(cwd)!
    const sessionDir = join(root, '.dsh', 'sessions', bucket, sessionId)
    mkdirSync(sessionDir, { recursive: true })
    const logPath = join(sessionDir, 'session.jsonl')
    const lines = [
      JSON.stringify({ type: 'session', version: 4, id: sessionId, cwd, createdAt: 1000 }),
      JSON.stringify({
        type: 'tool/call',
        seq: 1,
        time: 1100,
        data: {
          callId: 'c1',
          name: 'bash',
          arguments: JSON.stringify({
            command: './done.sh',
            description: 'Completed job',
            run_in_background: true
          })
        }
      }),
      JSON.stringify({
        type: 'tool/result',
        seq: 2,
        time: 1105,
        data: {
          message: {
            toolCallId: 'c1',
            isError: false,
            content: [{ type: 'text', text: 'started background job bash-done-1' }]
          }
        }
      }),
      JSON.stringify({
        type: 'job/settled',
        seq: 3,
        time: 2100,
        data: {
          jobId: 'bash-done-1',
          owner: sessionId,
          kind: 'bash',
          label: './done.sh',
          startedAt: 1105,
          finishedAt: 2100,
          status: 'completed',
          cause: 'producer',
          producerReported: true,
          detail: 'exit code: 0'
        }
      }),
      JSON.stringify({
        type: 'tool/call',
        seq: 4,
        time: 3000,
        data: {
          callId: 'c2',
          name: 'bash',
          arguments: JSON.stringify({
            command: './orphan.sh',
            description: 'Orphaned job',
            run_in_background: true
          })
        }
      }),
      JSON.stringify({
        type: 'tool/result',
        seq: 5,
        time: 3005,
        data: {
          message: {
            toolCallId: 'c2',
            isError: false,
            content: [{ type: 'text', text: 'started background job bash-orphan-2' }]
          }
        }
      })
    ]
    writeFileSync(logPath, `${lines.join('\n')}\n`, 'utf8')

    const imported = await prepareDshImport(
      sessionId,
      { filePath: logPath },
      JOURNAL_RUNNING_PREVIEW_LIMITS,
      1024 * 1024
    )
    expect(imported.ok).toBe(true)
    if (imported.ok) {
      const taskBlocks = imported.items.flatMap((item) =>
        item.body.kind === 'message' ? item.body.blocks.filter(isBackgroundTaskBlock) : []
      )
      expect(taskBlocks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            taskId: 'bash-done-1',
            label: 'Completed job',
            state: 'done',
            startedAt: 1105,
            settledAt: 2100
          }),
          expect.objectContaining({
            taskId: 'bash-orphan-2',
            label: 'Orphaned job',
            state: 'unverifiable'
          })
        ])
      )
    }
  })

  it('wires DSH Cordis job-kill bridge on DSH_LAUNCH_SPEC instructions for Stop control', async () => {
    const dir = makeTempDir('dsh-kill-bridge-')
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
    const killed: { id: string; caller?: string; reason?: string }[] = []
    let disposer: (() => void) | undefined
    const jobCtx = {
      jobs: {
        kill: (id: string, caller?: string, reason?: string) => {
          killed.push({ id, caller, reason })
          if (id === 'bash-running') {
            return 'requested'
          }
          if (id === 'bash-done') {
            return 'already-finished'
          }
          throw Object.assign(new Error('permission denied'), { code: 'JOB_FOREIGN_SESSION' })
        },
        events: {
          subscribe: () => () => {}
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
    try {
      await expect(launched!.backgroundTaskStop!.probe()).resolves.toBe(true)
      await expect(
        launched!.backgroundTaskStop!.stop({ sessionId: SESSION, taskId: 'bash-running' })
      ).resolves.toBe('killed')
      expect(killed[0]).toEqual({
        id: 'bash-running',
        caller: SESSION,
        reason: 'Stopped by user in Orca'
      })
      await expect(
        launched!.backgroundTaskStop!.stop({ sessionId: SESSION, taskId: 'bash-done' })
      ).resolves.toBe('gone')
      await expect(
        launched!.backgroundTaskStop!.stop({ sessionId: SESSION, taskId: 'bash-foreign' })
      ).resolves.toBe('refused')
    } finally {
      disposer?.()
      await launched?.release?.()
    }
  })
})
