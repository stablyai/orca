import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { openStopJournal } from '../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { createClaudeJournalTranslator } from '../structured/journal/claude-structured-journal-translation'

// A foreground forked command through the real translator and the real journal writer, with its
// own transcript on disk as Claude Code writes it beside the parent session.
const SESSION = '5913d71f-9029-401e-884e-b83f97e21bf2'
const TASK = 'a5ae968a7e49ce6de'
const REF = 'forked-command-code-review'
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const started = {
  type: 'system',
  subtype: 'task_started',
  uuid: uuid(900),
  task_id: TASK,
  run_id: 'run-1',
  description: '/code-review',
  subagent_type: 'general-purpose',
  is_backgrounded: false,
  spawn_depth: 1,
  task_type: 'local_agent',
  session_id: SESSION,
  skip_transcript: true,
  ambient: true
}
const notification = (status: string) => ({
  type: 'system',
  subtype: 'task_notification',
  uuid: uuid(901),
  task_id: TASK,
  run_id: 'run-1',
  status,
  summary: '/code-review',
  session_id: SESSION,
  skip_transcript: true,
  ambient: true
})
const line = (record: Record<string, unknown>) =>
  `${JSON.stringify({ sessionId: SESSION, agentId: TASK, isSidechain: true, ...record })}\n`
const call = (n: number, id: string, message = 'm-call') =>
  line({
    type: 'assistant',
    uuid: uuid(n),
    message: {
      role: 'assistant',
      id: `${message}-${id}`,
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id, name: 'Bash', input: { command: `echo ${id}` } }]
    }
  })
const result = (n: number, id: string, isError = false) =>
  line({
    type: 'user',
    uuid: uuid(n),
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, content: `ran ${id}`, is_error: isError }]
    }
  })
const say = (n: number, text: string, message = 'm-report') =>
  line({
    type: 'assistant',
    uuid: uuid(n),
    message: {
      role: 'assistant',
      id: message,
      stop_reason: 'end_turn',
      content: [{ type: 'text', text }]
    }
  })
// Claude forwards the fork's own frames, named after the command, only once it has ended.
const forwarded = (type: 'assistant' | 'user', n: number, content: unknown[]) => ({
  type,
  uuid: uuid(n),
  session_id: SESSION,
  parent_tool_use_id: REF,
  agent_id: TASK,
  message: { role: type, content }
})

let root: string
let journal: ReturnType<typeof openStopJournal>
let file: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-forked-reports-'))
  journal = openStopJournal()
  const cwd = join(root, 'repo')
  const bucket = join(root, 'projects', encodeClaudeProjectPath(cwd))
  mkdirSync(join(bucket, SESSION, 'subagents'), { recursive: true })
  writeFileSync(join(bucket, `${SESSION}.jsonl`), '')
  file = join(bucket, SESSION, 'subagents', `agent-${TASK}.jsonl`)
  writeFileSync(
    file,
    line({ type: 'user', uuid: uuid(1), isMeta: true, message: { role: 'user', content: 'go' } }) +
      line({ type: 'attachment', uuid: uuid(2), attachment: {} })
  )
  route = { projectsDir: join(root, 'projects'), cwd, providerSessionId: SESSION }
})
afterEach(() => {
  journal.close()
  rmSync(root, { recursive: true, force: true })
})
let route: { projectsDir: string; cwd: string; providerSessionId: string } | null

function chat() {
  const sink = {
    ...journal.sink,
    optionalRoom: () => ({ epoch: 'e', fits: true, wait: () => () => {} })
  }
  const translator = createClaudeJournalTranslator({
    sink,
    forkedCommands: { sink, route: () => route, writable: () => true }
  })
  const send = (message: Record<string, unknown>) =>
    translator.handle({ type: 'message', sessionId: 'chat-1', observedAt: 1_000, message })
  return { translator, send }
}

const tools = () => journal.items().filter((item) => item.body.kind === 'tool-call')
const tool = (id: string): AgentJournalRenderItem['body'] | undefined =>
  tools().find((item) => item.body.kind === 'tool-call' && item.body.callId === id)?.body
const reportTexts = () =>
  journal.items().flatMap((item) =>
    item.body.kind === 'message' && item.body.role === 'assistant'
      ? [
          {
            agentId: item.agentId,
            blocks: item.body.blocks.map((block) =>
              block.type === 'text' ? [block.text, block.presentation] : block.type
            )
          }
        ]
      : []
  )
// ast-grep-ignore: test-no-real-time-wait -- proves nothing more lands; the follower reads real files on its own 250 ms rereads
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('a forked command followed through its own transcript', () => {
  it('shows its steps while it runs and its report once after success, beside the delayed frames', async () => {
    const { send } = chat()
    send(started)
    // A pause and resume keep it followed.
    for (const status of ['paused', 'running']) {
      send({
        type: 'system',
        subtype: 'task_updated',
        task_id: TASK,
        session_id: SESSION,
        patch: { status }
      })
    }
    appendFileSync(file, call(10, 't1') + result(11, 't1'))
    await vi.waitFor(() => expect(tool('t1')).toMatchObject({ state: 'completed' }))
    appendFileSync(file, call(12, 't2') + result(13, 't2', true) + call(14, 't3'))
    await vi.waitFor(() => expect(tool('t3')).toMatchObject({ state: 'running' }))
    expect(tool('t2')).toMatchObject({ state: 'failed' })
    expect(reportTexts()).toEqual([])

    // Another agent's line, an earlier message, and a report split across two records of one message.
    appendFileSync(
      file,
      result(15, 't3') +
        line({ ...JSON.parse(say(16, 'not mine')), agentId: 'other' }) +
        line({ ...JSON.parse(say(16, 'copied')), sessionId: 'another-session' }) +
        say(17, 'progress note', 'm-early').replace('"end_turn"', '"tool_use"') +
        result(18, 't-unknown') +
        say(19, '## Report\n\n- one', 'm-final') +
        say(20, 'Final line.', 'm-final')
    )
    send(notification('completed'))
    // The delayed call after its result has landed keeps it settled; its own result still writes.
    send(forwarded('assistant', 10, [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]))
    expect(tool('t1')).toMatchObject({ state: 'completed' })
    send(forwarded('user', 11, [{ type: 'tool_result', tool_use_id: 't1', content: 'ran t1' }]))

    await vi.waitFor(() => expect(reportTexts()).toHaveLength(2), { timeout: 4_000 })
    expect(reportTexts()).toEqual([
      { agentId: TASK, blocks: [['## Report\n\n- one', 'subagent-result']] },
      { agentId: TASK, blocks: [['Final line.', 'subagent-result']] }
    ])
    expect(
      tools().map((item) => [item.body.kind === 'tool-call' && item.body.callId, item.agentId])
    ).toEqual([
      ['t1', TASK],
      ['t2', TASK],
      ['t3', TASK]
    ])
    expect(tool('t3')).toMatchObject({ state: 'completed' })
    // Nothing the file wrote became the session's own row.
    expect(
      journal
        .items()
        .filter(
          (item) =>
            item.agentId === undefined &&
            (item.body.kind === 'tool-call' ||
              (item.body.kind === 'message' && item.body.role === 'assistant'))
        )
    ).toEqual([])
  })

  it('writes nothing more once Stop is sent, and no report without the matching success', async () => {
    const stopped = chat()
    stopped.send(started)
    appendFileSync(file, call(10, 't1'))
    await vi.waitFor(() => expect(tool('t1')).toMatchObject({ state: 'running' }))
    stopped.translator.forkedCommands?.revoke()
    appendFileSync(file, result(11, 't1') + say(12, 'done'))
    stopped.send(notification('completed'))
    await settle(1_200)
    expect(tool('t1')).toMatchObject({ state: 'running' })
    expect(reportTexts()).toEqual([])
  })

  it('lands nothing while a stop is being decided, and resumes once it is released', async () => {
    const held = chat()
    held.send(started)
    appendFileSync(file, call(10, 't1'))
    await vi.waitFor(() => expect(tool('t1')).toBeDefined())
    const release = held.translator.forkedCommands!.hold()
    appendFileSync(file, call(11, 't2'))
    await settle(600)
    expect(tool('t2')).toBeUndefined()
    release()
    await vi.waitFor(() => expect(tool('t2')).toMatchObject({ state: 'running' }))
  })

  it('leaves the report missing after a failure, and while its last line is still open', async () => {
    const failed = chat()
    failed.send(started)
    appendFileSync(file, say(10, 'partial'))
    failed.send(notification('failed'))
    await settle(1_200)
    expect(reportTexts()).toEqual([])

    const open = chat()
    open.send({ ...started, uuid: uuid(950) })
    appendFileSync(file, say(11, 'cut off').slice(0, -1))
    open.send(notification('completed'))
    await settle(1_500)
    expect(reportTexts()).toEqual([])
  })

  it('stops following once the launch is no longer this owner’s or the start is replaced', async () => {
    const replaced = chat()
    replaced.send(started)
    appendFileSync(file, call(10, 't1'))
    await vi.waitFor(() => expect(tool('t1')).toBeDefined())
    replaced.send({ ...started, uuid: uuid(951) })
    appendFileSync(file, call(11, 't2'))
    await settle(600)
    expect(tool('t2')).toBeUndefined()

    const moved = chat()
    moved.send({ ...started, uuid: uuid(952) })
    route = null
    appendFileSync(file, call(12, 't3'))
    await settle(600)
    expect(tool('t3')).toBeUndefined()
  })

  it('follows only a foreground fork start, and each run of one command on its own', async () => {
    const { send } = chat()
    const controls = [
      { description: 'ambient housekeeping' },
      { spawn_depth: 2 },
      { is_backgrounded: true },
      { tool_use_id: 'toolu_1' }
    ]
    controls.forEach((control, index) => {
      const id = `c${index}${TASK.slice(2)}`
      writeFileSync(
        file.replace(TASK, id),
        line({ ...JSON.parse(call(30 + index, `c${index}`)), agentId: id })
      )
      send({ ...started, ...control, uuid: uuid(960 + index), task_id: id })
    })
    await settle(600)
    expect(tools()).toEqual([])

    const second = 'b5ae968a7e49ce6de'
    const secondFile = file.replace(TASK, second)
    writeFileSync(secondFile, '')
    send(started)
    send({ ...started, uuid: uuid(970), task_id: second, run_id: 'run-2' })
    appendFileSync(file, call(10, 't1'))
    appendFileSync(secondFile, line({ ...JSON.parse(call(20, 't2')), agentId: second }))
    await vi.waitFor(() => expect(tool('t1')).toBeDefined())
    await vi.waitFor(() => expect(tool('t2')).toBeDefined())
    expect(
      tools()
        .map((item) => item.agentId)
        .sort()
    ).toEqual([TASK, second])
  })

  it('drains a burst larger than the journal takes at once, in order', async () => {
    // Room for at most eight rows per admission, as near a pause mark.
    const sink = {
      ...journal.sink,
      optionalRoom: (_bytes: number, operations: number) => ({
        epoch: 'e',
        fits: operations <= 9,
        wait: () => () => {}
      })
    }
    const translator = createClaudeJournalTranslator({
      sink,
      forkedCommands: { sink, route: () => route, writable: () => true }
    })
    translator.handle({ type: 'message', sessionId: 'chat-1', observedAt: 1_000, message: started })
    const ids = Array.from({ length: 30 }, (_, n) => `b${n}`)
    appendFileSync(
      file,
      line({
        type: 'assistant',
        uuid: uuid(40),
        message: {
          role: 'assistant',
          id: 'm-burst',
          stop_reason: 'tool_use',
          content: ids.map((id) => ({ type: 'tool_use', id, name: 'Bash', input: {} }))
        }
      })
    )
    await vi.waitFor(() => expect(tools()).toHaveLength(30), { timeout: 4_000 })
    expect(tools().map((item) => item.body.kind === 'tool-call' && item.body.callId)).toEqual(ids)
  })

  it('drops a row observed in another journal epoch at the writer', () => {
    journal.sink.tryReviseResolvedItem?.(
      100_000,
      {
        kind: 'guarded-item',
        identity: { provider: 'claude', sessionId: SESSION, uuid: uuid(1) },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'old' }] },
        change: 'update',
        epoch: 'earlier'
      },
      { turnScope: { kind: 'thread' } }
    )
    expect(journal.items()).toEqual([])
  })

  describe('behind a writer that holds its admitted writes', () => {
    const journals = createTrackedJournalOpener()
    afterEach(() => journals.closeAll())

    // The real sink queue over a real journal whose writer holds every write until released.
    async function heldWriter() {
      const store = await journals.open({
        identity: {
          sessionId: 'chat-1',
          workspaceId: 'workspace-1',
          hostId: 'local',
          agent: 'claude',
          providerHandle: claudeProviderHandle(SESSION, null)
        },
        stateDirectory: join(root, 'state'),
        now: () => 1_700_000_000
      })
      let release = () => {}
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      const append = store.appendSteps.bind(store)
      Object.assign(store, {
        appendSteps: async (...args: Parameters<typeof append>) => {
          await held
          return append(...args)
        }
      })
      const deferred = createDeferredStructuredAgentSessionEventSink({
        ...testEventSinkLogging('chat-1'),
        watermarks: { pauseQueuedOperations: 6, lowQueuedOperations: 2 },
        readingControl: { pauseReading: () => {}, resumeReading: () => {} }
      })
      deferred.bind({ journal: store, fence: 1, publish: () => {} })
      const room = deferred.sink.optionalRoom!
      let waiting = 0
      // Frames are delivered as soon as handled; only the queue and its writer are under test.
      const sink = {
        ...deferred.sink,
        onJournalBound: undefined,
        optionalRoom: (bytes: number, operations: number) => {
          const offered = room(bytes, operations)
          return (
            offered && {
              ...offered,
              wait: (wake: () => void) => {
                waiting++
                const stop = offered.wait(wake)
                let stopped = false
                return () => {
                  waiting -= stopped ? 0 : 1
                  stopped = true
                  stop()
                }
              }
            }
          )
        }
      }
      const translator = createClaudeJournalTranslator({
        sink,
        forkedCommands: { sink, route: () => route, writable: () => true }
      })
      const send = (message: Record<string, unknown>) =>
        translator.handle({ type: 'message', sessionId: 'chat-1', observedAt: 1_000, message })
      // Admitted writes the writer still holds leave no room for an optional batch, short of the
      // pause mark.
      const fill = () => {
        for (let n = 0; room(0, 3)?.fits; n++) {
          deferred.sink.appendItem(
            { provider: 'claude', sessionId: SESSION, uuid: uuid(500 + n) },
            { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `filler ${n}` }] },
            { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          )
        }
        expect(room(0, 0)?.fits).toBe(true)
      }
      return {
        translator,
        send,
        fill,
        release: () => release(),
        waiting: () => waiting,
        items: () => readTestJournalItems(store),
        close: () => deferred.close()
      }
    }

    it('lands its held rows and report once the writer settles, without a retry call', async () => {
      const writer = await heldWriter()
      writer.send(started)
      writer.fill()
      appendFileSync(file, call(10, 't1') + result(11, 't1') + say(12, 'Held report.'))
      writer.send(notification('completed'))
      await vi.waitFor(() => expect(writer.waiting()).toBe(1), { timeout: 4_000 })
      expect(
        (await writer.items()).filter((item) => item.agentId === TASK && item.body.kind !== 'turn')
      ).toEqual([])

      writer.release()
      await vi.waitFor(
        async () => {
          const rows = (await writer.items()).filter((item) => item.agentId === TASK)
          expect(rows.find((item) => item.body.kind === 'tool-call')?.body).toMatchObject({
            callId: 't1',
            state: 'completed'
          })
          expect(
            rows.flatMap((item) =>
              item.body.kind === 'message' && item.body.role === 'assistant'
                ? item.body.blocks.map((block) => block.type === 'text' && block.text)
                : []
            )
          ).toEqual(['Held report.'])
        },
        { timeout: 4_000 }
      )
      expect(writer.waiting()).toBe(0)
      writer.close()
    })

    it('leaves no wait behind when disposed while it waits', async () => {
      const writer = await heldWriter()
      writer.send(started)
      writer.fill()
      // The first row still fits; the second waits.
      appendFileSync(file, call(10, 't1') + call(13, 't2'))
      await vi.waitFor(() => expect(writer.waiting()).toBe(1), { timeout: 4_000 })
      writer.translator.dispose()
      expect(writer.waiting()).toBe(0)
      writer.release()
      writer.close()
    })
  })
})
