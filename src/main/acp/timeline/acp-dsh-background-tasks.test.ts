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

    // Non-terminal job_kill request keeps bash-111 running until real settlement arrives.
    const killRequested = h.callTool(
      'call_kill_ok',
      'job_kill',
      { job_id: 'bash-111', reason: 'no longer needed' },
      { text: 'requested cancellation of job bash-111' },
      400
    )
    expect(h.blocks(killRequested)).toEqual([
      expect.objectContaining({
        taskId: 'bash-111',
        state: 'working',
        startedAt: 101
      })
    ])
    expect(h.translator.backgroundTasks.runningIds).toContain('bash-111')

    // A later actual settlement (e.g. completed with exit code 2 or killed) updates bash-111 cleanly.
    const settledAfterKillReq = h.apply(
      h.translator.notification(
        'dsh/job_settled',
        {
          jobId: 'bash-111',
          status: 'killed',
          detail: 'Stopped by user',
          finishedAt: 420,
          knownOnly: true
        },
        420
      ),
      420
    )
    expect(h.blocks(settledAfterKillReq)).toEqual([
      expect.objectContaining({
        taskId: 'bash-111',
        state: 'idle',
        settledAt: 420
      })
    ])
    expect(h.translator.backgroundTasks.runningIds).not.toContain('bash-111')

    // job_list completed without exit code must NOT latch done so later job_output exit code 3 marks blocked.
    h.callTool(
      'call_start_err',
      'bash',
      { command: './broken.sh', description: 'Broken script', run_in_background: true },
      { text: 'started background job bash-err' },
      430
    )
    const listedErr = h.callTool(
      'call_list_err',
      'job_list',
      {},
      { text: 'bash-err [bash] completed — ./broken.sh' },
      440
    )
    expect(h.blocks(listedErr)).toEqual([
      expect.objectContaining({
        taskId: 'bash-err',
        state: 'unverifiable'
      })
    ])
    const outputErr = h.callTool(
      'call_out_err',
      'job_output',
      { job_id: 'bash-err' },
      { text: 'fatal error\n[status: completed, exit code: 3]' },
      450
    )
    expect(h.blocks(outputErr)).toEqual([
      expect.objectContaining({
        taskId: 'bash-err',
        state: 'blocked',
        error: expect.stringContaining('exit code: 3')
      })
    ])

    // Structured job_list completed with arbitrary non-exit detail must NOT latch done so exit code 3 marks blocked.
    h.callTool(
      'call_start_struct_err',
      'bash',
      { command: './broken-struct.sh', description: 'Structured broken', run_in_background: true },
      { text: 'started background job bash-struct-err' },
      455
    )
    const listedStruct = h.callTool(
      'call_list_struct',
      'job_list',
      {},
      {
        rawOutput: {
          jobs: [
            {
              id: 'bash-struct-err',
              kind: 'bash',
              label: './broken-struct.sh',
              status: 'completed',
              detail: 'finished'
            },
            {
              id: 'bash-struct-ok',
              kind: 'bash',
              label: './ok-struct.sh',
              status: 'completed',
              exitCode: 0
            }
          ]
        }
      },
      460
    )
    expect(h.blocks(listedStruct)).toEqual([
      expect.objectContaining({
        taskId: 'bash-struct-err',
        state: 'unverifiable'
      }),
      expect.objectContaining({
        taskId: 'bash-struct-ok',
        state: 'done'
      })
    ])
    const outputStructErr = h.callTool(
      'call_out_struct_err',
      'job_output',
      { job_id: 'bash-struct-err' },
      { text: 'boom\n[status: completed, exit code: 3]' },
      470
    )
    expect(h.blocks(outputStructErr)).toEqual([
      expect.objectContaining({
        taskId: 'bash-struct-err',
        state: 'blocked',
        error: expect.stringContaining('exit code: 3')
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
          turn: 1,
          step: 2,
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
          turn: 1,
          step: 2,
          message: {
            toolCallId: 'c1',
            isError: false,
            content: [{ type: 'text', text: 'started background job bash-done-1' }]
          }
        }
      }),
      JSON.stringify({
        type: 'user/message',
        seq: 3,
        time: 1500,
        data: {
          id: 'u-later',
          source: { kind: 'user' },
          content: [{ type: 'text', text: 'Follow-up turn while job runs' }]
        }
      }),
      JSON.stringify({
        type: 'job/settled',
        seq: 4,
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
        type: 'user/message',
        seq: 5,
        time: 5000,
        data: {
          id: 'n-late',
          source: { kind: 'tool-jobs', form: 'notice' },
          content: [
            {
              type: 'text',
              text: 'background job bash-done-1 (bash: ./done.sh) finished [status: completed, exit code: 0]. Output:\ndone output'
            }
          ]
        }
      }),
      JSON.stringify({
        type: 'tool/call',
        seq: 6,
        time: 6000,
        data: {
          turn: 2,
          step: 1,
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
        seq: 7,
        time: 6005,
        data: {
          turn: 2,
          step: 1,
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
      const doneIdx = imported.items.findIndex(
        (item) =>
          item.identity.provider === 'legacy' &&
          item.identity.recordId === 'background-task:bash-done-1'
      )
      const laterUserIdx = imported.items.findIndex(
        (item) => item.identity.provider === 'legacy' && item.identity.recordId === 'u-later'
      )
      // Task row stays at its launch position (before later turns) rather than appended at EOF.
      expect(doneIdx).toBeGreaterThan(-1)
      expect(laterUserIdx).toBeGreaterThan(doneIdx)

      const taskBlocks = imported.items.flatMap((item) =>
        item.body.kind === 'message' ? item.body.blocks.filter(isBackgroundTaskBlock) : []
      )
      expect(taskBlocks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            taskId: 'bash-done-1',
            parentToolUseId: 'dsh:1:2:c1',
            label: 'Completed job',
            state: 'done',
            startedAt: 1105,
            settledAt: 2100,
            summary: 'done output'
          }),
          expect.objectContaining({
            taskId: 'bash-orphan-2',
            parentToolUseId: 'dsh:2:1:c2',
            label: 'Orphaned job',
            state: 'unverifiable'
          })
        ])
      )
    }

    // Tight retainedBytes budget evicts early turns AND their task rows instead of leaking orphans past budget.
    const budgeted = await prepareDshImport(
      sessionId,
      { filePath: logPath },
      JOURNAL_RUNNING_PREVIEW_LIMITS,
      1_400
    )
    expect(budgeted.ok).toBe(true)
    if (budgeted.ok) {
      const retainedTaskIds = budgeted.items.flatMap((item) =>
        item.body.kind === 'message'
          ? item.body.blocks.filter(isBackgroundTaskBlock).map((block) => block.taskId)
          : []
      )
      expect(retainedTaskIds).not.toContain('bash-done-1')
    }

    // 257 background jobs within the 16 MiB window keep metadata for every retained row (none stuck working).
    const bulkSessionId = 'dsh-bulk-257'
    const bulkSessionDir = join(root, '.dsh', 'sessions', bucket, bulkSessionId)
    mkdirSync(bulkSessionDir, { recursive: true })
    const bulkLog = join(bulkSessionDir, 'session.jsonl')
    const bulkLines: string[] = [
      JSON.stringify({
        type: 'session',
        version: 4,
        id: bulkSessionId,
        cwd,
        createdAt: 1000
      })
    ]
    let seq = 1
    for (let i = 0; i < 257; i += 1) {
      bulkLines.push(
        JSON.stringify({
          type: 'tool/call',
          seq: seq++,
          time: 1000 + i * 2,
          data: {
            turn: 1,
            step: i,
            callId: `bulk-${i}`,
            name: 'bash',
            arguments: JSON.stringify({
              command: `echo job-${i}`,
              description: `Job ${i}`,
              run_in_background: true
            })
          }
        }),
        JSON.stringify({
          type: 'tool/result',
          seq: seq++,
          time: 1001 + i * 2,
          data: {
            turn: 1,
            step: i,
            message: {
              toolCallId: `bulk-${i}`,
              isError: false,
              content: [{ type: 'text', text: `started background job bash-bulk-${i}` }]
            }
          }
        })
      )
    }
    // Explicitly settle the very oldest job (#0) after launch #256; job #1 stays unsettled for finalize().
    bulkLines.push(
      JSON.stringify({
        type: 'job/settled',
        seq: seq++,
        time: 9000,
        data: {
          jobId: 'bash-bulk-0',
          owner: bulkSessionId,
          kind: 'bash',
          label: 'echo job-0',
          startedAt: 1001,
          finishedAt: 9000,
          status: 'completed',
          cause: 'producer',
          producerReported: true,
          detail: 'exit code: 0'
        }
      })
    )
    writeFileSync(bulkLog, `${bulkLines.join('\n')}\n`, 'utf8')
    const bulkImported = await prepareDshImport(
      bulkSessionId,
      { filePath: bulkLog },
      JOURNAL_RUNNING_PREVIEW_LIMITS,
      16 * 1024 * 1024
    )
    expect(bulkImported.ok).toBe(true)
    if (bulkImported.ok) {
      const bulkBlocks = bulkImported.items.flatMap((item) =>
        item.body.kind === 'message' ? item.body.blocks.filter(isBackgroundTaskBlock) : []
      )
      expect(bulkBlocks.length).toBe(257)
      expect(bulkBlocks.find((b) => b.taskId === 'bash-bulk-0')).toEqual(
        expect.objectContaining({ taskId: 'bash-bulk-0', state: 'done', settledAt: 9000 })
      )
      expect(bulkBlocks.find((b) => b.taskId === 'bash-bulk-1')).toEqual(
        expect.objectContaining({ taskId: 'bash-bulk-1', state: 'unverifiable' })
      )
      expect(bulkBlocks.filter((b) => b.state === 'working')).toEqual([])
    }

    // Timeout-promoted foreground job in transcript import uses structured unsettled job/registered,
    // while foreground stdout spoofing (where job/settled preceded tool/result) creates zero tasks.
    const promoSessionId = 'dsh-promo-import'
    const promoSessionDir = join(root, '.dsh', 'sessions', bucket, promoSessionId)
    mkdirSync(promoSessionDir, { recursive: true })
    const promoLog = join(promoSessionDir, 'session.jsonl')
    const promoLines = [
      JSON.stringify({
        type: 'session',
        version: 4,
        id: promoSessionId,
        cwd,
        createdAt: 1000
      }),
      // Spoofed foreground stdout: job/settled lands BEFORE tool/result.
      JSON.stringify({
        type: 'tool/call',
        seq: 1,
        time: 1010,
        data: {
          turn: 1,
          step: 1,
          callId: 'fg-spoof',
          name: 'bash',
          arguments: JSON.stringify({ command: 'echo fake', run_in_background: false })
        }
      }),
      JSON.stringify({
        type: 'job/registered',
        seq: 2,
        time: 1011,
        data: {
          jobId: 'bash-fg-real',
          owner: promoSessionId,
          kind: 'bash',
          label: 'echo fake',
          startedAt: 1011,
          toolCall: { callId: 'fg-spoof', rootCallId: 'fg-spoof' }
        }
      }),
      JSON.stringify({
        type: 'job/settled',
        seq: 3,
        time: 1012,
        data: {
          jobId: 'bash-fg-real',
          owner: promoSessionId,
          kind: 'bash',
          label: 'echo fake',
          startedAt: 1011,
          finishedAt: 1012,
          status: 'completed',
          cause: 'producer',
          producerReported: true,
          detail: 'exit code: 0'
        }
      }),
      JSON.stringify({
        type: 'tool/result',
        seq: 4,
        time: 1013,
        data: {
          turn: 1,
          step: 1,
          message: {
            toolCallId: 'fg-spoof',
            isError: false,
            content: [
              {
                type: 'text',
                text: '[still running after 30000ms; moved to background job bash-fake]'
              }
            ]
          }
        }
      }),
      // Real timeout-promoted foreground job: job/registered is STILL unsettled at tool/result time.
      JSON.stringify({
        type: 'tool/call',
        seq: 5,
        time: 2000,
        data: {
          turn: 1,
          step: 2,
          callId: 'fg-promo',
          name: 'bash',
          arguments: JSON.stringify({ command: 'npm test', description: 'Run tests' })
        }
      }),
      JSON.stringify({
        type: 'job/registered',
        seq: 6,
        time: 2001,
        data: {
          jobId: 'bash-promo-imp',
          owner: promoSessionId,
          kind: 'bash',
          label: 'npm test',
          startedAt: 2001,
          toolCall: { callId: 'fg-promo', rootCallId: 'fg-promo' }
        }
      }),
      JSON.stringify({
        type: 'tool/result',
        seq: 7,
        time: 32000,
        data: {
          turn: 1,
          step: 2,
          message: {
            toolCallId: 'fg-promo',
            isError: false,
            content: [
              {
                type: 'text',
                text: 'running...\n[still running after 30000ms; moved to background job bash-promo-imp]'
              }
            ]
          }
        }
      }),
      JSON.stringify({
        type: 'job/settled',
        seq: 8,
        time: 45000,
        data: {
          jobId: 'bash-promo-imp',
          owner: promoSessionId,
          kind: 'bash',
          label: 'npm test',
          startedAt: 2001,
          finishedAt: 45000,
          status: 'completed',
          cause: 'producer',
          producerReported: true,
          detail: 'exit code: 0'
        }
      })
    ]
    writeFileSync(promoLog, `${promoLines.join('\n')}\n`, 'utf8')
    const promoImported = await prepareDshImport(
      promoSessionId,
      { filePath: promoLog },
      JOURNAL_RUNNING_PREVIEW_LIMITS,
      1024 * 1024
    )
    expect(promoImported.ok).toBe(true)
    if (promoImported.ok) {
      const promoBlocks = promoImported.items.flatMap((item) =>
        item.body.kind === 'message' ? item.body.blocks.filter(isBackgroundTaskBlock) : []
      )
      expect(promoBlocks).toEqual([
        expect.objectContaining({
          taskId: 'bash-promo-imp',
          parentToolUseId: 'dsh:1:2:fg-promo',
          label: 'Run tests',
          state: 'done',
          startedAt: 2001,
          settledAt: 45000
        })
      ])
    }
  })

  it('retains an early knownOnly settlement that arrives before its ACP launch receipt', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)

    // Fast job settles in session.jsonl before ACP delivers the bash tool completion receipt.
    const earlyEvents = h.apply(
      h.translator.notification(
        'dsh/job_settled',
        {
          jobId: 'bash-fast-1',
          kind: 'bash',
          label: './quick.sh',
          status: 'completed',
          detail: 'exit code: 0',
          startedAt: 100,
          finishedAt: 150,
          knownOnly: true
        },
        150
      ),
      150
    )
    expect(earlyEvents).toEqual([])

    // Later notice also enriches the early settlement while preserving authoritative finishedAt.
    h.apply(
      h.translator.notification(
        'dsh/job_settled',
        {
          jobId: 'bash-fast-1',
          status: 'completed',
          summary: 'quick ok',
          finishedAt: 190,
          knownOnly: true
        },
        190
      ),
      190
    )

    // Launch receipt arrives afterward and settles immediately instead of staying stuck running.
    const launched = h.callTool(
      'call_fast',
      'bash',
      { command: './quick.sh', description: 'Quick job', run_in_background: true },
      { text: 'started background job bash-fast-1' },
      200
    )
    expect(h.blocks(launched)).toEqual([
      expect.objectContaining({
        taskId: 'bash-fast-1',
        parentToolUseId: 'call_fast',
        label: 'Quick job',
        state: 'done',
        startedAt: 100,
        settledAt: 150,
        summary: 'quick ok'
      })
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.parentStatusAtRest()).toEqual({ stateName: 'done' })

    // When early settlement lacks startedAt, fall back to the launch receipt timestamp.
    h.apply(
      h.translator.notification(
        'dsh/job_settled',
        {
          jobId: 'bash-fast-nostart',
          status: 'completed',
          detail: 'exit code: 0',
          finishedAt: 350,
          knownOnly: true
        },
        350
      ),
      350
    )
    const launchedNoStart = h.callTool(
      'call_fast_2',
      'bash',
      { command: './quick2.sh', description: 'Quick 2', run_in_background: true },
      { text: 'started background job bash-fast-nostart' },
      310
    )
    expect(h.blocks(launchedNoStart)).toEqual([
      expect.objectContaining({
        taskId: 'bash-fast-nostart',
        state: 'done',
        startedAt: 311,
        settledAt: 350
      })
    ])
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
      ).resolves.toBe('requested')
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
