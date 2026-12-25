import { describe, expect, it } from 'vitest'
import type { ConnectorSource } from '../../shared/connectors/external-conversation-link'
import { CONNECTOR_PROMPT_LIMITS } from '../../shared/connector-prompt-contract'
import { claudeApprovalItem } from '../claude/structured/journal/claude-structured-prompt-items'
import type { ConversationChat } from './external-conversation-chat'
import { pendingChatPrompt } from './external-conversation-chat-prompts'

function projectApproval(
  source: ConnectorSource,
  input: { description?: string; command: string; dangerouslyDisableSandbox?: boolean }
) {
  const body = claudeApprovalItem({
    requestId: 'req-1',
    promptKey: 'bash-1',
    toolUseId: 'tu-1',
    toolName: 'Bash',
    kind: 'approval',
    displayName: 'Bash',
    description: input.description,
    input: {
      command: input.command,
      ...(input.description ? { description: input.description } : {}),
      ...(input.dangerouslyDisableSandbox ? { dangerouslyDisableSandbox: true } : {})
    },
    suggestions: [],
    questionIds: [],
    settle: () => undefined
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub supplying publishedWork for pendingChatPrompt.
  const chat = {
    publishedWork: () => ({
      actionablePrompts: [{ itemId: 'item_1', revision: 1, observedAt: 1, body }]
    })
  } as unknown as ConversationChat
  return pendingChatPrompt(chat, {
    source,
    externalId: 'ext:1',
    sessionId: 'sess-1',
    agent: 'claude',
    paneKey: 'pane:1',
    bot: { kind: 'bot-chat', botId: 'bot-scout' },
    createdAt: 1_700_000_000_000
  })
}

it.each([
  ['claude', ['allow', 'deny']],
  ['grok', [undefined, undefined]]
])('marks only options Orca worded itself (%s)', (provider, expected) => {
  const body = {
    kind: 'approval',
    title: 'Run a command?',
    detail: null,
    options: [
      { id: 'allow', label: 'Allow', intent: 'allow_once' },
      { id: 'deny', label: 'Deny', intent: 'reject_once' }
    ]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ConversationChat stub with only what pendingChatPrompt reads.
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1, provider }) } },
    publishedWork: () => ({
      actionablePrompts: [{ itemId: 'item_1', revision: 1, observedAt: 1, body }]
    })
  } as unknown as ConversationChat
  const prompt = pendingChatPrompt(chat, {
    source: 'lark',
    externalId: 'ext:1',
    sessionId: 'sess-1',
    agent: 'claude',
    paneKey: 'pane:1',
    createdAt: 1_700_000_000_000
  })
  expect(prompt?.kind === 'approval' && prompt.options.map(({ own }) => own)).toEqual(expected)
})

describe('pendingChatPrompt approvalSummary', () => {
  it('fences shell commands on markdown connectors and keeps Telegram and iMessage plain', () => {
    const command = 'echo `date` *a* **b** && echo ```tri```'
    for (const source of ['lark', 'slack', 'discord'] as const) {
      const prompt = projectApproval(source, { description: 'Print timestamp', command })
      expect(prompt?.kind).toBe('approval')
      if (prompt?.kind === 'approval') {
        expect(prompt.summary).toBe(`Print timestamp\n\n\`\`\`\`\n${command}\n\`\`\`\``)
      }
    }

    for (const source of ['telegram', 'imessage'] as const) {
      const plain = projectApproval(source, { description: 'Print timestamp', command })
      expect(plain?.kind).toBe('approval')
      if (plain?.kind === 'approval') {
        expect(plain.summary).toBe(`Print timestamp\n\n${command}`)
      }
    }
  })

  it('does not repeat the command when prose already contains it while still preserving other arguments', () => {
    const lark = projectApproval('lark', {
      description: 'Run echo ok',
      command: 'echo ok',
      dangerouslyDisableSandbox: true
    })
    expect(lark?.kind).toBe('approval')
    if (lark?.kind === 'approval') {
      expect(lark.summary).toBe('Run echo ok\n\n```\n{"dangerouslyDisableSandbox":true}\n```')
      expect(lark.summary?.match(/echo ok/g)).toHaveLength(1)
    }

    for (const source of ['telegram', 'imessage'] as const) {
      const plain = projectApproval(source, {
        description: 'Run echo ok',
        command: 'echo ok',
        dangerouslyDisableSandbox: true
      })
      expect(plain?.kind).toBe('approval')
      if (plain?.kind === 'approval') {
        expect(plain.summary).toBe('Run echo ok\n\n{"dangerouslyDisableSandbox":true}')
        expect(plain.summary?.match(/echo ok/g)).toHaveLength(1)
      }
    }

    // Substring match inside a prose word ("ls" inside "tools") must NOT suppress the command.
    const substringMatch = projectApproval('lark', {
      description: 'List tools',
      command: 'ls',
      dangerouslyDisableSandbox: true
    })
    expect(substringMatch?.kind).toBe('approval')
    if (substringMatch?.kind === 'approval') {
      expect(substringMatch.summary).toBe(
        'List tools\n\n```\nls\n{"dangerouslyDisableSandbox":true}\n```'
      )
    }
  })

  it('reclaims command budget when embedded backticks would oversize an initial fence', () => {
    const command = `printf x # ${'`'.repeat(750)}`
    const lark = projectApproval('lark', { command })
    expect(lark?.kind).toBe('approval')
    if (lark?.kind === 'approval') {
      const summary = lark.summary ?? ''
      expect(Buffer.byteLength(summary, 'utf-8')).toBeLessThanOrEqual(
        CONNECTOR_PROMPT_LIMITS.maxTextBytes
      )
      const lines = summary.split('\n')
      const openFence = lines[0] ?? ''
      const closeFence = lines.at(-1) ?? ''
      const inner = lines.slice(1, -1).join('\n')
      expect(openFence).toMatch(/^`{3,}$/)
      expect(closeFence).toBe(openFence)
      expect(inner).toContain('printf x # ')
      const longestInnerRun = Math.max(0, ...(inner.match(/`+/g)?.map((r) => r.length) ?? []))
      expect(openFence.length).toBeGreaterThan(longestInnerRun)
    }
  })

  it('clips oversized descriptions and commands within maxTextBytes while keeping the closing fence intact', () => {
    const lark = projectApproval('lark', {
      description: `${'a'.repeat(1_600)} echo ok`,
      command: `python3 -c "${'z'.repeat(2_000)}"`
    })
    expect(lark?.kind).toBe('approval')
    if (lark?.kind === 'approval') {
      expect(Buffer.byteLength(lark.summary ?? '', 'utf-8')).toBeLessThanOrEqual(
        CONNECTOR_PROMPT_LIMITS.maxTextBytes
      )
      expect(lark.summary).toContain('```\npython3 -c')
      expect(lark.summary?.endsWith('\n```')).toBe(true)
    }

    // Even when claudeApprovalItem truncates >4 KB tool JSON mid-object, Bash detail stays fenced and bounded.
    const truncatedJson = projectApproval('lark', {
      description: 'Run massive script',
      command: `python3 -c "${'q'.repeat(10_000)}"`
    })
    expect(truncatedJson?.kind).toBe('approval')
    if (truncatedJson?.kind === 'approval') {
      expect(Buffer.byteLength(truncatedJson.summary ?? '', 'utf-8')).toBeLessThanOrEqual(
        CONNECTOR_PROMPT_LIMITS.maxTextBytes
      )
      expect(truncatedJson.summary).toContain('```\n')
      expect(truncatedJson.summary?.endsWith('\n```')).toBe(true)
    }
  })
})
