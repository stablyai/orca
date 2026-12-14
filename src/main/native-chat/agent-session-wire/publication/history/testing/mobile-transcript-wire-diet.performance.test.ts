import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import { isRecord } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { itemBlocks } from '../../../../../../shared/agent-session/view/structured-agent-session-item-blocks'
import { projectMobileStatusSummary } from '../../../../../runtime/rpc/methods/structured-sessions/subscriptions/structured-agent-session-status-stream'
import { journalPayload } from '../../../../agent-session-journal/item-lifecycle/journal-payload-bounds'
import { BOUNDED_FRAME_READER } from '../agent-session-bounded-frames'
import { boundedFrameItem } from '../agent-session-bounded-frame-item'
import {
  readAgentSessionHistory,
  readAgentSessionHydrationFrame
} from '../agent-session-history-page'
import { agentJournalItemForWire, CLIENT_HISTORY_READER } from '../agent-session-item-wire-form'
import { fixture, item } from './agent-session-history-contract.test-fixture'

const wireSizes = (payload: unknown) => {
  const buf = Buffer.from(JSON.stringify(payload), 'utf8')
  return { raw: buf.byteLength, gzip1: gzipSync(buf, { level: 1 }).byteLength }
}
const utf8Len = (s = '') => Buffer.byteLength(s, 'utf8')
const wireRow = (body: AgentJournalItemBody) => ({
  itemId: 'item-1',
  sequence: 1,
  revision: 1,
  observedAt: 1_001,
  turnScope: AGENT_JOURNAL_THREAD_SCOPE,
  body
})
const boundBody = (body: AgentJournalItemBody) =>
  boundedFrameItem(agentJournalItemForWire(wireRow(body))).item
const append = (ordinal: number, body: AgentJournalItemBody, agentId?: string) =>
  fixture.journal.appendItem(item(ordinal), body, {
    fence: 1,
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    ...(agentId ? { agentId } : {})
  })
const tool = (
  name: string,
  input: unknown,
  output?: string,
  state: 'running' | 'completed' = 'completed',
  callId?: string
): AgentJournalItemBody => ({
  kind: 'tool-call',
  name,
  input,
  state,
  ...(callId ? { callId } : {}),
  ...(output !== undefined ? { output: journalPayload(output) } : {})
})
const statusFrame = (
  provider: string,
  kind: string,
  payload: string,
  tone?: string,
  text = `${provider} · ${kind}`
): AgentJournalItemBody => ({
  kind: 'status',
  text,
  ...(tone ? { tone } : {}),
  providerFrame: { provider, kind, payload: journalPayload(payload) }
})
const hydrateMobile = () =>
  readAgentSessionHydrationFrame(
    fixture.journal,
    1,
    BOUNDED_FRAME_READER,
    undefined,
    false,
    'own-agent'
  )
const msg = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

// Guards the mobile wire-diet bounds from PR #62401 (Part A of #59627).
describe('mobile transcript & status wire diet', () => {
  it('trims settled tool outputs to 256 B with fullOutputItemId hydration while keeping running output intact', async () => {
    const full = 'line-of-tool-output-0123456789abcdef\n'.repeat(450)
    const bashIn = { command: `pnpm test ${'x'.repeat(2_000)}`, description: 'Run tests' }
    await append(1, tool('Bash', bashIn, full, 'completed', 'settled'))
    await append(
      2,
      tool('Bash', { command: 'tail -f app.log' }, 'chunk\n'.repeat(400), 'running', 'running')
    )

    const { result: page } = await hydrateMobile()
    const findCall = (id: string) =>
      page.items.find((e) => e.body.kind === 'tool-call' && e.body.callId === id)!
    const settled = findCall('settled')
    const running = findCall('running')

    expect(settled.shortened).toBe(true)
    if (settled.body.kind !== 'tool-call') {
      throw new Error('expected tool-call')
    }
    expect(settled.body.output).toMatchObject({ truncated: true, byteLength: utf8Len(full) })
    expect(utf8Len(settled.body.output?.head)).toBeLessThanOrEqual(256)
    const input = isRecord(settled.body.input) ? settled.body.input : null
    const cmd = typeof input?.command === 'string' ? input.command : ''
    expect(utf8Len(cmd)).toBeLessThanOrEqual(512)
    expect(cmd.endsWith('…')).toBe(true)
    expect(input?.description).toBe('Run tests')

    const res = itemBlocks(settled)?.blocks.find((b) => b.type === 'tool-result')
    expect(res?.type === 'tool-result' && res.fullOutputItemId).toBe(settled.itemId)

    const detail = await fixture.journal.reads.itemDetail(settled.itemId)
    expect(detail?.body.kind === 'tool-call' && detail.body.output).toMatchObject({
      head: full,
      truncated: false
    })

    expect(running.shortened).toBeUndefined()
    expect(running.body.kind === 'tool-call' && running.body.output?.truncated).toBe(false)
    expect(
      running.body.kind === 'tool-call' ? utf8Len(running.body.output?.head) : 0
    ).toBeGreaterThan(2_000)
  })

  it('preserves edit tools, legacy Diff patches, Begin Patch, task lists, path keys, and semantic provider frames', () => {
    const big = 'a'.repeat(2_000)
    const patch = `apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: a.ts\n@@\n-${big}\n+${big}\n*** End Patch\nEOF`
    for (const [name, input] of [
      ['Edit', { file_path: '/repo/a.ts', old_string: big, new_string: big }],
      ['exec', { command: patch }],
      ['TodoWrite', { todos: [{ content: big, status: 'in_progress' }] }],
      ['update_plan', { plan: [{ step: big, status: 'in_progress' }] }],
      ['update_steps', { steps: [{ title: big, status: 'in_progress' }] }]
    ] as const) {
      expect(boundBody(tool(name, input)).body).toMatchObject({ input })
    }

    const diffPatch = `--- a.ts\n+++ a.ts\n@@ -1 +1 @@\n-${big}\n+${big}`
    const legacyDiff = boundBody(tool('Diff', { path: 'a.ts' }, diffPatch))
    expect(legacyDiff.body.kind === 'tool-call' && legacyDiff.body.output).toMatchObject({
      head: diffPatch,
      truncated: false
    })

    const longPath = `/repo/${'nested/'.repeat(90)}target.ts`
    const jsonCmd = boundBody(
      tool('exec', JSON.stringify({ file_path: longPath, command: `echo ${'z'.repeat(1_500)}` }))
    )
    const parsed = JSON.parse(String(jsonCmd.body.kind === 'tool-call' ? jsonCmd.body.input : ''))
    expect(parsed.file_path).toBe(longPath)
    expect(utf8Len(parsed.command)).toBeLessThanOrEqual(512)

    const deep = Array.from({ length: 3_000 }).reduce<unknown>((acc) => [acc], 'leaf')
    const boundedDeep = boundedFrameItem({
      item: wireRow(tool('Bash', { data: deep })),
      bytes: 6_100
    }).item
    expect(boundedDeep.shortened).toBe(true)
    expect(wireSizes(boundedDeep).raw).toBeLessThan(1024)

    const semantic = JSON.stringify({ data: 's'.repeat(1_200) })
    const cases: [string, string, string?, string?][] = [
      ['codex', 'notification:turn/plan/updated'],
      ['antigravity', 'plan'],
      ['claude', 'message:assistant:content:fallback'],
      ['codex', 'notification:model/rerouted'],
      ['orca', 'notice:account-switch'],
      ['orca', 'notice:permission-next-message'],
      ['claude', 'message:result:success', 'error', 'err'],
      ['codex', 'notification:item/autoApprovalReview/completed', undefined, 'denied'],
      ['orca', 'bot-create-offer:destination.v1', undefined, 'offer'],
      ['antigravity', 'failure-notice', 'error', 'Verification Required']
    ]
    for (const [provider, kind, tone, text] of cases) {
      const formed = boundBody(statusFrame(provider, kind, semantic, tone, text))
      expect(formed.body.kind === 'status' && formed.body.providerFrame?.payload).toMatchObject({
        head: semantic,
        truncated: false
      })
    }

    const wordless = boundBody(
      statusFrame('claude', 'message:result:success', `{"r":"${'r'.repeat(4_000)}"}`)
    )
    expect(wordless.body.kind === 'status' && wordless.body.providerFrame?.payload).toMatchObject({
      head: '',
      truncated: true
    })

    const diag = boundBody(
      statusFrame(
        'codex',
        'notification:guardianWarning',
        `{"d":"${'w'.repeat(4_000)}"}`,
        'warning',
        'Warning'
      )
    )
    expect(diag.body.kind === 'status' && diag.body.providerFrame?.payload.truncated).toBe(true)
    expect(
      diag.body.kind === 'status' ? utf8Len(diag.body.providerFrame?.payload.head) : Infinity
    ).toBeLessThanOrEqual(512)
  })

  it('drops non-root subagent rows without bogus removals and enforces raw + gzip-1 wire budgets', async () => {
    let seq = 0
    await append(++seq, {
      kind: 'message',
      role: 'assistant',
      blocks: [
        {
          type: 'subagent-group',
          groupId: 'grp-1',
          agents: [{ id: 'sub-1', label: 'Explore', state: 'completed' }]
        }
      ]
    })
    for (let i = 0; i < 20; i += 1) {
      const cmd = { command: `node -e "${'const x = 1; '.repeat(120)}"`, description: `Step ${i}` }
      const out = `tool-${i}-${`${i % 97}:`.repeat(2_000)}`
      await append(++seq, tool('Bash', cmd, out, 'completed', `c-${i}`))
      const subOut = `sub-${i}-${'y'.repeat(8_000)}`
      await append(
        ++seq,
        tool('Read', { file_path: `/repo/sub-${i}.ts` }, subOut, 'completed', `sub-c-${i}`),
        'sub-1'
      )
    }
    for (let i = 0; i < 10; i += 1) {
      const blob = JSON.stringify({ idx: i, blob: `u${i}_`.repeat(1_500) })
      await append(++seq, statusFrame('codex', 'notification:tokenUsage', blob))
    }

    const desktopPage = (
      await readAgentSessionHydrationFrame(fixture.journal, 1, CLIENT_HISTORY_READER)
    ).result
    const mobilePage = (await hydrateMobile()).result
    expect(mobilePage.items.some((e) => e.agentId !== undefined)).toBe(false)
    expect(
      mobilePage.items.some(
        (e) => e.body.kind === 'message' && e.body.blocks.some((b) => b.type === 'subagent-group')
      )
    ).toBe(true)

    const before = fixture.journal.cursor()
    await append(++seq, msg('child'), 'sub-1')
    await append(++seq, msg('root'))
    const forward = await readAgentSessionHistory(
      fixture.journal,
      { sessionId: 'session-1', direction: 'after', cursor: before, limit: 40 },
      { scope: 'own-agent', reader: BOUNDED_FRAME_READER }
    )
    expect(forward.ok && forward.page.items).toHaveLength(1)
    expect(forward.ok && forward.page.items[0]?.agentId).toBeUndefined()
    expect(forward.ok && forward.page.removedItemIds).toEqual([])

    expect(wireSizes(desktopPage).raw).toBeGreaterThan(300 * 1024)
    expect(wireSizes(mobilePage).raw).toBeLessThan(35 * 1024)
    expect(wireSizes(mobilePage).gzip1).toBeLessThan(8 * 1024)

    const desktopStatus: AgentSessionStatusSummary[] = Array.from({ length: 140 }, (_, i) => ({
      sessionId: `sess-${i}`,
      workspaceId: `ws-${i % 20}`,
      agent: 'claude',
      status: 'idle',
      latestPrompt: `Investigate mobile wire budget ${i} ${'p'.repeat(300)}`,
      lastAssistantMessage: `Completed analysis ${i} ${'m'.repeat(500)}`,
      updatedAt: 1_700_000_000_000 + i
    }))
    const mobileStatus = desktopStatus.map(projectMobileStatusSummary)
    expect(
      mobileStatus.every((r) => r.latestPrompt === '' && r.lastAssistantMessage === undefined)
    ).toBe(true)
    expect(wireSizes({ type: 'snapshot', sessions: desktopStatus }).raw).toBeGreaterThan(120 * 1024)
    expect(wireSizes({ type: 'snapshot', sessions: mobileStatus }).raw).toBeLessThan(28 * 1024)
    expect(wireSizes({ type: 'snapshot', sessions: mobileStatus }).gzip1).toBeLessThan(4 * 1024)
  })
})
