import { describe, expect, it, beforeEach } from 'vitest'

import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { journalItemHasSideEffects } from '../../shared/agent-session/requests/tool-call-side-effects'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpItemOwnership } from '../acp/timeline/acp-item-ownership'
import { AcpToolTimeline } from '../acp/timeline/acp-tool-timeline'
import { codexImageItemBody } from '../codex/structured/items/codex-image-item-translation'

import type { EmptyRetrySend } from './external-conversation-reply-empty-retry'

import { retryAskerOf } from './external-conversation-turn-ends'

import {
  NOW,
  installReplyMatrix,
  admit,
  asked,
  start,
  stampOf
} from './connector-reply-matrix.test-fixture'

// The empty-turn retry over the restart matrix's real journal, fill and recovery.

installReplyMatrix()

describe('an empty turn is asked once more, from its live end only', () => {
  const call = {
    kind: 'tool-call',
    name: 'Read',
    input: { file_path: 'a' },
    state: 'completed'
  } as const
  const tool = (key: string, at: number): AgentJournalRenderItem => ({
    itemId: `tool-${key}`,
    revision: 1,
    sequence: at,
    observedAt: at,
    body: call,
    turnScope: { kind: 'turn', turnItemId: key }
  })
  const asks: AgentJournalMessageItem[] = []
  const send =
    (result: Awaited<ReturnType<EmptyRetrySend>>): EmptyRetrySend =>
    async (_id, body) => {
      asks.push(body)
      return result
    }
  beforeEach(() => asks.splice(0))
  const asking = (result: Awaited<ReturnType<EmptyRetrySend>>) =>
    start({ bot: true, continuationsSettled: Promise.resolve(), retry: { send: send(result) } })
  const stamps = [stampOf('d1')]
  const ended = { sessionId: 'chat-1', stamps, prose: '', bot: true, links: [] }
  const solo = { ...ended, ...retryAskerOf(asked('d1'), stamps) }
  const end = (opener: string, key = 'item:t1', toolsRan = false) => ({
    turnItemId: key,
    openerItemId: agentJournalSubmissionKey(opener),
    outcome: 'success' as const,
    toolsRan,
    turnStartedAt: NOW,
    live: true as const
  })
  const liveEnd = (p: ReturnType<typeof start>, key: string, opener: string, toolsRan: boolean) =>
    p.fillTurn({ ...solo, ...end(opener, key, toolsRan) })

  it('asks once after reads; the retry still empty, its words before a tool included, closes with no answer', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), tool('item:t1', 40), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', false)
    expect(p.outcomes()).toEqual({ d1: { outcome: null } })
    admit(p.db, 'r1', asks[0]!)
    p.show([...p.items(), p.message('r1'), ...p.turn('item:t2', 'r1', 'completed')])
    await p.fillTurn({ ...solo, earlierProse: 'Let me check.', ...end('r1', 'item:t2') })
    await p.publish()
    expect(asks).toHaveLength(1)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'no_answer', head: 'd1' } })
  })

  it('never holds a row an older build admitted: its own quiet rule fills it live', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.db.prepare('UPDATE journal_connector_replies SET quiet_rule=NULL').run()
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', false)
    expect([asks.length, p.outcomes().d1?.outcome]).toEqual([0, 'no_answer'])
  })

  it('never asks after a tool that may have acted; the thread hears so at once', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'completed')])
    await liveEnd(p, 'item:t1', 'm1', true)
    expect(asks).toHaveLength(0)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'no_answer', head: 'd1', toolsRan: true } })
  })

  it.each([null, 'Write', 'Read'])(
    'answers with the saved image without retrying (trailing tool: %s)',
    async (trailingTool) => {
      const p = asking('accepted')
      admit(p.db, 'm1', asked('d1'))
      const key = 'item:t1'
      const image: AgentJournalRenderItem = {
        ...tool(key, 40),
        itemId: 'image-1',
        body: codexImageItemBody({
          id: 'image-1',
          type: 'imageGeneration',
          status: 'completed',
          savedPath: '/workspace/generated.png'
        })
      }
      const trailing = trailingTool
        ? [{ ...tool(key, 41), body: { ...call, name: trailingTool } }]
        : []
      const [turn] = p.turn(key, 'm1', 'completed')
      p.show([p.message('m1'), image, ...trailing, { ...turn!, sequence: 42, observedAt: 42 }])
      const { prose, botProse, toolsRan } = structuredAgentSessionTurnReply(p.items(), key)
      await p.fillTurn({
        ...solo,
        ...end('m1', key, toolsRan),
        prose: botProse,
        earlierProse: prose
      })
      expect([asks.length, p.outcomes()]).toEqual([
        0,
        { d1: { outcome: 'answered', prose: 'Generated image', head: 'd1' } }
      ])
    }
  )

  it('requires a completed generated image with a file path', () => {
    const path = '/workspace/image.png'
    const generation = { id: 'image-1', type: 'imageGeneration', status: 'completed' }
    const attachment: AgentJournalMessageItem = {
      kind: 'message',
      role: 'assistant',
      blocks: [{ type: 'image-ref', path }]
    }
    const displayOnly = [
      codexImageItemBody({ id: 'view-1', type: 'imageView', path }),
      codexImageItemBody({ ...generation, status: 'failed', savedPath: path }),
      codexImageItemBody({ ...generation, status: 'in_progress', savedPath: path }),
      codexImageItemBody(generation),
      codexImageItemBody({ ...generation, result: 'cG5n', savedPath: ' ' }),
      attachment,
      { ...attachment, role: 'user' as const },
      {
        ...attachment,
        blocks: [{ type: 'text' as const, text: '::orca-visual{file="chart.html"}' }]
      }
    ]
    const saved = codexImageItemBody({ ...generation, savedPath: path })
    expect([saved, ...displayOnly].map(journalItemHasSideEffects)).toEqual([
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false
    ])
  })

  it('never asks for a turn found at boot; its words before its last tool still answer', async () => {
    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.recovery.boot()
    expect(asks).toHaveLength(0)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'answered', prose: 'Here it is.', head: 'd1' } })
  })

  it('at boot, a chat that posted into its thread keeps its earlier words out of the answer', async () => {
    const p = start({ bot: true, retry: { posted: true, send: send('accepted') } })
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.recovery.boot()
    expect(asks).toHaveLength(0)
    expect(p.outcomes().d1?.outcome).toBe('no_answer')
  })

  it('never asks when the chat tried a post of its own in the turn', async () => {
    const p = start({ bot: true, retry: { posted: true, send: send('accepted') } })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...p.turn('item:t1', 'm1', 'completed')])
    await p.fillTurn({ ...solo, earlierProse: 'Posting it.', ...end('m1') })
    expect(asks).toHaveLength(0)
    expect(p.outcomes()).toEqual({ d1: { outcome: 'no_answer', head: 'd1' } })
  })

  it('keeps the root’s answer when a child’s tool call lands after it', async () => {
    const p = start({ bot: true, continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    const child = { ...tool('item:t1', 60), agentId: 'sub-1' }
    p.show([p.message('m1'), ...said.slice(0, 1), child, ...said.slice(1)])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'answered', prose: 'Here it is.', head: 'd1' }
    })
  })

  it('never asks for a turn that answered more than its opener; its earlier words answer', async () => {
    const p = asking('accepted')
    const both = ['d1', 'd2'].map((id, at) => (admit(p.db, `m${at + 1}`, asked(id)), stampOf(id)))
    p.show([p.message('m1'), p.message('m2'), ...p.turn('item:t1', 'm1', 'completed')])
    await p.fillTurn({ ...ended, stamps: both, earlierProse: 'Done.', ...end('m1') })
    expect([asks.length, p.outcomes().d2?.prose]).toEqual([0, 'Done.'])
  })

  it('closes under one answer when the ask is refused, with words from before its tool', async () => {
    const p = asking('refused')
    admit(p.db, 'm1', asked('d1', ['d2']))
    const said = p.turn('item:t1', 'm1', 'completed', 'Here it is.')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.fillTurn({ ...solo, stamps: [{ ...stampOf('d1'), carried: ['d2'] }], ...end('m1') })
    await p.publish()
    const closed = { outcome: 'answered', prose: 'Here it is.', head: 'd1' }
    expect([asks.length, p.outcomes()]).toEqual([1, { d1: closed, d2: closed }])
  })

  it('stays quiet when the ask is refused and its words before its tool were the quiet marker', async () => {
    const p = asking('refused')
    admit(p.db, 'm1', asked('d1', ['d2']))
    const said = p.turn('item:t1', 'm1', 'completed', 'NO_REPLY')
    p.show([p.message('m1'), ...said.slice(0, 1), tool('item:t1', 60), ...said.slice(1)])
    await p.fillTurn({ ...solo, stamps: [{ ...stampOf('d1'), carried: ['d2'] }], ...end('m1') })
    await p.publish()
    expect([asks.length, p.outcomes()]).toEqual([
      1,
      { d1: { outcome: 'quiet', head: 'd1' }, d2: { outcome: 'quiet', head: 'd2' } }
    ])
  })

  it('preserves an earlier substantive reply across Antigravity ACP task teardown and trailing NO_REPLY', async () => {
    const owners = new AcpItemOwnership()
    owners.open('item:t1')
    const timeline = new AcpToolTimeline(owners)
    const [killEvent] = timeline.translate(
      {
        toolCallId: 'call-kill-36',
        title: 'Manage task',
        kind: 'other',
        status: 'completed',
        rawInput: { Action: 'kill', TaskId: 'conv/task-36' }
      },
      ANTIGRAVITY_ACP_DIALECT,
      { thread: 'chat-1', turn: 'item:t1' }
    )
    if (!killEvent || !('body' in killEvent) || killEvent.body.kind !== 'tool-call') {
      throw new Error('expected tool-call event from AcpToolTimeline.translate')
    }
    const killItem: AgentJournalRenderItem = {
      itemId: 'tool-kill-36',
      revision: 1,
      sequence: 60,
      observedAt: 60,
      body: killEvent.body,
      turnScope: { kind: 'turn', turnItemId: 'item:t1' }
    }

    const p = asking('accepted')
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', ['Root cause found.', 'NO_REPLY'])
    const [answerRow, quietRow, turnRow] = said
    p.show([
      p.message('m1'),
      tool('item:t1', 40),
      { ...answerRow!, sequence: 50, observedAt: 50 },
      killItem,
      { ...quietRow!, sequence: 70, observedAt: 70 },
      { ...turnRow!, sequence: 80, observedAt: 80 }
    ])
    const { prose, botProse, toolsRan, fromBeforeTeardown } = structuredAgentSessionTurnReply(
      p.items(),
      'item:t1'
    )
    await p.fillTurn({
      ...solo,
      ...end('m1', 'item:t1', toolsRan),
      prose: botProse,
      earlierProse: prose,
      ...(fromBeforeTeardown ? { fromBeforeTeardown } : {})
    })
    expect([asks.length, p.outcomes()]).toEqual([
      0,
      { d1: { outcome: 'answered', prose: 'Root cause found.', head: 'd1' } }
    ])
  })

  it('suppresses cleanup commentary before task teardown when the turn already posted into the thread', async () => {
    const p = start({ bot: true, retry: { posted: true, send: send('accepted') } })
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', [
      'Stopping the background watcher now.',
      'NO_REPLY'
    ])
    const [commentaryRow, quietRow, turnRow] = said
    const killTool: AgentJournalRenderItem = {
      ...tool('item:t1', 60),
      itemId: 'tool-kill',
      body: {
        kind: 'tool-call',
        name: 'manage_task',
        input: { Action: 'kill', TaskId: 'conv/task-36' },
        state: 'completed'
      }
    }
    p.show([
      p.message('m1'),
      tool('item:t1', 40),
      { ...commentaryRow!, sequence: 50, observedAt: 50 },
      killTool,
      { ...quietRow!, sequence: 70, observedAt: 70 },
      { ...turnRow!, sequence: 80, observedAt: 80 }
    ])
    const { prose, botProse, toolsRan, fromBeforeTeardown } = structuredAgentSessionTurnReply(
      p.items(),
      'item:t1'
    )
    await p.fillTurn({
      ...solo,
      ...end('m1', 'item:t1', toolsRan),
      prose: botProse,
      earlierProse: prose,
      ...(fromBeforeTeardown ? { fromBeforeTeardown } : {})
    })
    expect([asks.length, p.outcomes()]).toEqual([0, { d1: { outcome: 'quiet', head: 'd1' } }])
  })

  it('keeps an already-replied turn quiet across restart even with trailing task teardown and NO_REPLY', async () => {
    const p = start({ bot: true, continuationsSettled: Promise.resolve() })
    admit(p.db, 'm1', asked('d1'))
    const said = p.turn('item:t1', 'm1', 'completed', ['Posting the file.', 'NO_REPLY'])
    const [preReplyRow, quietRow, turnRow] = said
    const botReplyTool: AgentJournalRenderItem = {
      ...tool('item:t1', 55),
      itemId: 'tool-reply',
      body: {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'orca bot reply --text "Done" --file shot.png' },
        state: 'completed'
      }
    }
    const killTool: AgentJournalRenderItem = {
      ...tool('item:t1', 60),
      itemId: 'tool-kill',
      body: {
        kind: 'tool-call',
        name: 'manage_task',
        input: { Action: 'kill', TaskId: 'conv/task-36' },
        state: 'completed'
      }
    }
    p.show([
      p.message('m1'),
      { ...preReplyRow!, sequence: 50, observedAt: 50 },
      botReplyTool,
      killTool,
      { ...quietRow!, sequence: 70, observedAt: 70 },
      { ...turnRow!, sequence: 80, observedAt: 80 }
    ])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({ d1: { outcome: 'quiet', head: 'd1' } })
  })
})
