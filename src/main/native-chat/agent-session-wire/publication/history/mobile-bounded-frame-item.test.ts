import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import type {
  AgentJournalBoundedPayload,
  AgentJournalRenderItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND,
  CODEX_PLAN_UPDATED_FRAME_KIND
} from '../../../../../shared/native-chat/transcript/notices/native-chat-provider-frame-summary'
import { agentJournalItemForWire } from './agent-session-item-wire-form'
import { boundedFrameItem } from './agent-session-bounded-frame-item'
import {
  MOBILE_BOUNDED_DIAGNOSTIC_FRAME_HEAD_BYTES,
  MOBILE_BOUNDED_TOOL_OUTPUT_HEAD_BYTES,
  mobileCompactBoundedItem
} from './mobile-bounded-frame-item'

function makeBoundedPayload(head: string, truncated = false): AgentJournalBoundedPayload {
  return {
    head,
    byteLength: Buffer.byteLength(head, 'utf8'),
    digest: 'sha256:test',
    truncated
  }
}

function makeToolCallItem(
  overrides: Partial<Extract<AgentJournalRenderItem['body'], { kind: 'tool-call' }>> & {
    itemId?: string
  }
): AgentJournalRenderItem {
  const { itemId = 'tool-1', ...bodyOverrides } = overrides
  return {
    itemId,
    sequence: 1,
    revision: 1,
    observedAt: 1_700_000_000_000,
    body: {
      kind: 'tool-call',
      callId: `call-${itemId}`,
      name: 'Bash',
      state: 'completed',
      input: { command: 'pnpm test' },
      ...bodyOverrides
    }
  }
}

type StatusExtra = {
  text?: string
  tone?: string
  presentation?: string
}

function makeStatusItem(
  itemId: string,
  provider: string,
  kind: string,
  head: string,
  extra: StatusExtra = {}
): AgentJournalRenderItem {
  return {
    itemId,
    sequence: 2,
    revision: 1,
    observedAt: 1_700_000_000_000,
    body: {
      kind: 'status',
      text: extra.text ?? `${provider} · ${kind}`,
      ...(extra.tone ? { tone: extra.tone } : {}),
      ...(extra.presentation ? { presentation: extra.presentation } : {}),
      providerFrame: {
        provider,
        kind,
        payload: makeBoundedPayload(head)
      }
    }
  }
}

describe('mobileCompactBoundedItem and boundedFrameItem', () => {
  it('trims settled tool-call output heads to 256 B with shortened+truncated markers while leaving running calls intact', () => {
    const bigOutput = 'line of output\n'.repeat(1000)
    const settled = makeToolCallItem({
      itemId: 'settled-1',
      state: 'completed',
      output: makeBoundedPayload(bigOutput)
    })
    const running = makeToolCallItem({
      itemId: 'running-1',
      state: 'running',
      output: makeBoundedPayload(bigOutput)
    })

    const compactedSettled = mobileCompactBoundedItem(settled)
    expect(compactedSettled.shortened).toBe(true)
    expect(compactedSettled.body.kind).toBe('tool-call')
    if (compactedSettled.body.kind === 'tool-call') {
      expect(compactedSettled.body.output?.truncated).toBe(true)
      expect(
        Buffer.byteLength(compactedSettled.body.output?.head ?? '', 'utf8')
      ).toBeLessThanOrEqual(MOBILE_BOUNDED_TOOL_OUTPUT_HEAD_BYTES)
      expect(compactedSettled.body.output?.byteLength).toBe(Buffer.byteLength(bigOutput, 'utf8'))
    }

    const compactedRunning = mobileCompactBoundedItem(running)
    expect(compactedRunning).toBe(running)
  })

  it('keeps desktop CLIENT_HISTORY_READER WeakMap isolated from mobile boundedFrameItem', () => {
    const bigOutput = 'x'.repeat(12_000)
    const item = makeToolCallItem({
      itemId: 'shared-1',
      output: makeBoundedPayload(bigOutput)
    })

    const desktopForm = agentJournalItemForWire(item)
    const mobileForm = boundedFrameItem(desktopForm)
    const desktopFormAfter = agentJournalItemForWire(item)

    expect(mobileForm.bytes).toBeLessThan(desktopForm.bytes)
    expect(desktopFormAfter.item).toBe(desktopForm.item)
    if (desktopFormAfter.item.body.kind === 'tool-call') {
      expect(desktopFormAfter.item.body.output?.head.length).toBe(12_000)
    }
  })

  it('strips wordless non-semantic providerFrame payloads, caps diagnostic ones, and preserves all 9 semantic kinds', () => {
    const hugeJson = JSON.stringify({ tools: Array.from({ length: 400 }, (_, i) => `tool_${i}`) })

    const wordlessInit = makeStatusItem('init-1', 'claude', 'message:system:init', hugeJson)
    const compactedInit = mobileCompactBoundedItem(wordlessInit)
    expect(compactedInit.shortened).toBe(true)
    if (compactedInit.body.kind === 'status') {
      expect(compactedInit.body.providerFrame?.payload.head).toBe('')
      expect(compactedInit.body.providerFrame?.payload.truncated).toBe(true)
      expect(compactedInit.body.providerFrame?.kind).toBe('message:system:init')
    }

    const diagnostic = makeStatusItem('diag-1', 'claude', 'message:system:warning', hugeJson, {
      text: 'Rate limit notice',
      tone: 'warning'
    })
    const compactedDiag = mobileCompactBoundedItem(diagnostic)
    expect(compactedDiag.shortened).toBe(true)
    if (compactedDiag.body.kind === 'status') {
      expect(
        Buffer.byteLength(compactedDiag.body.providerFrame?.payload.head ?? '', 'utf8')
      ).toBeLessThanOrEqual(MOBILE_BOUNDED_DIAGNOSTIC_FRAME_HEAD_BYTES)
      expect(compactedDiag.body.providerFrame?.payload.truncated).toBe(true)
    }

    type SemanticStatusCase = [string, string, StatusExtra?]
    const semanticCases: SemanticStatusCase[] = [
      ['claude', 'message:assistant:content:fallback'],
      ['claude', CLAUDE_LOCAL_COMMAND_OUTPUT_FRAME_KIND],
      ['claude', 'message:result:success'],
      ['orca', 'notice:account-switch'],
      ['orca', 'notice:permission-next-message'],
      ['orca', 'bot-create-offer:destination.v1'],
      ['codex', CODEX_PLAN_UPDATED_FRAME_KIND],
      ['codex', 'notification:item/autoApprovalReview/completed'],
      ['antigravity', 'failure-notice', { text: 'Verification Required', tone: 'error' }]
    ]

    for (const [provider, kind, extra] of semanticCases) {
      const semantic = makeStatusItem(`sem-${kind}`, provider, kind, hugeJson, extra)
      const result = mobileCompactBoundedItem(semantic)
      expect(result).toBe(semantic)
    }
  })

  it('caps bulk strings and non-patch shell commands while preserving label keys, EDIT_TOOL_NAMES, patches, and task lists', () => {
    const bulk = 'payload-content-'.repeat(400)
    const mcpCall = makeToolCallItem({
      itemId: 'mcp-1',
      name: 'mcp__linear__create_issue',
      input: {
        description: 'Short summary kept whole',
        url: 'https://example.com/issue/123',
        body: bulk
      }
    })
    const compactedMcp = mobileCompactBoundedItem(mcpCall)
    expect(compactedMcp.shortened).toBe(true)
    if (compactedMcp.body.kind === 'tool-call') {
      const input = compactedMcp.body.input
      expect(input).toMatchObject({
        description: 'Short summary kept whole',
        url: 'https://example.com/issue/123'
      })
      if (typeof input === 'object' && input !== null && 'body' in input) {
        expect(Buffer.byteLength(String(input.body), 'utf8')).toBeLessThanOrEqual(520)
      }
    }

    const longShell = makeToolCallItem({
      itemId: 'shell-long',
      name: 'shell',
      input: { command: `bash -lc 'echo hello; ${'x'.repeat(2000)}'` }
    })
    const compactedShell = mobileCompactBoundedItem(longShell)
    expect(compactedShell.shortened).toBe(true)
    if (
      compactedShell.body.kind === 'tool-call' &&
      typeof compactedShell.body.input === 'object' &&
      compactedShell.body.input !== null &&
      'command' in compactedShell.body.input
    ) {
      const cmd = String(compactedShell.body.input.command)
      expect(cmd.startsWith('echo hello;')).toBe(true)
      expect(Buffer.byteLength(cmd, 'utf8')).toBeLessThanOrEqual(520)
    }

    const patchShell = makeToolCallItem({
      itemId: 'shell-patch',
      name: 'shell',
      input: {
        command: `apply_patch <<'EOF'\n*** Begin Patch\n${'+a\n'.repeat(400)}*** End Patch\nEOF`
      }
    })
    expect(mobileCompactBoundedItem(patchShell)).toBe(patchShell)

    const editCall = makeToolCallItem({
      itemId: 'edit-1',
      name: 'Edit',
      input: { file_path: 'src/app.ts', old_string: bulk, new_string: `${bulk}!` }
    })
    expect(mobileCompactBoundedItem(editCall)).toBe(editCall)

    const agyEditCall = makeToolCallItem({
      itemId: 'agy-edit-1',
      name: 'replace_file_content',
      input: { TargetFile: 'src/app.ts', TargetContent: bulk, ReplacementContent: `${bulk}!` }
    })
    expect(mobileCompactBoundedItem(agyEditCall)).toBe(agyEditCall)

    const todoCall = makeToolCallItem({
      itemId: 'todo-1',
      name: 'TodoWrite',
      input: { todos: [{ id: '1', content: bulk, status: 'in_progress' }] }
    })
    expect(mobileCompactBoundedItem(todoCall)).toBe(todoCall)
  })

  it('enforces >80% wire-byte budget cut on heavy Bench-shaped chat fixtures (raw and gzip-1)', () => {
    const output12k = Array.from(
      { length: 240 },
      (_, i) => `row-${i}: ${i.toString(36).padStart(6, '0')} ok status=${(i * 17) % 97}`
    ).join('\n')
    const init17k = JSON.stringify({
      session: 'claude-heavy',
      tools: Array.from({ length: 450 }, (_, i) => ({
        name: `mcp_server_${i % 12}__action_${i}`,
        schemaHash: `${(i * 2654435761).toString(16)}`
      }))
    })

    const codexItems: AgentJournalRenderItem[] = [
      ...Array.from({ length: 50 }, (_, i) =>
        makeToolCallItem({
          itemId: `codex-tool-${i}`,
          name: 'exec',
          input: { command: `rg -n "pattern_${i}" src/` },
          output: makeBoundedPayload(output12k)
        })
      ),
      {
        itemId: 'codex-msg-1',
        sequence: 51,
        revision: 1,
        observedAt: 1_700_000_000_000,
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'All checks passed cleanly.' }]
        }
      }
    ]
    const codexLegacyJson = JSON.stringify(
      codexItems.map((item) => agentJournalItemForWire(item).item)
    )
    const codexMobileJson = JSON.stringify(
      codexItems.map((item) => boundedFrameItem(agentJournalItemForWire(item)).item)
    )
    const codexLegacyRaw = Buffer.byteLength(codexLegacyJson, 'utf8')
    const codexMobileRaw = Buffer.byteLength(codexMobileJson, 'utf8')
    const codexLegacyGz1 = gzipSync(Buffer.from(codexLegacyJson, 'utf8'), { level: 1 }).length
    const codexMobileGz1 = gzipSync(Buffer.from(codexMobileJson, 'utf8'), { level: 1 }).length

    expect(codexLegacyRaw).toBeGreaterThan(300_000)
    expect(codexMobileRaw).toBeLessThan(45_000)
    expect(codexMobileRaw / codexLegacyRaw).toBeLessThan(0.15)
    expect(codexMobileGz1 / codexLegacyGz1).toBeLessThan(0.2)

    const claudeItems: AgentJournalRenderItem[] = [
      ...Array.from({ length: 4 }, (_, i) =>
        makeStatusItem(`claude-init-${i}`, 'claude', 'message:system:init', init17k)
      ),
      ...Array.from({ length: 30 }, (_, i) =>
        makeToolCallItem({
          itemId: `claude-tool-${i}`,
          name: 'Read',
          input: { file_path: `src/file-${i}.ts` },
          output: makeBoundedPayload(output12k)
        })
      )
    ]
    const claudeLegacyJson = JSON.stringify(
      claudeItems.map((item) => agentJournalItemForWire(item).item)
    )
    const claudeMobileJson = JSON.stringify(
      claudeItems.map((item) => boundedFrameItem(agentJournalItemForWire(item)).item)
    )
    const claudeLegacyRaw = Buffer.byteLength(claudeLegacyJson, 'utf8')
    const claudeMobileRaw = Buffer.byteLength(claudeMobileJson, 'utf8')

    expect(claudeLegacyRaw).toBeGreaterThan(250_000)
    expect(claudeMobileRaw).toBeLessThan(35_000)
    expect(claudeMobileRaw / claudeLegacyRaw).toBeLessThan(0.15)
  })
})
