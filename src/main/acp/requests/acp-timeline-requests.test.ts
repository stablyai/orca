import { expect, it } from 'vitest'
import { acpPermissionPresentation } from './acp-timeline-requests'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'

const OPTIONS = [
  { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
  { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
  { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
]

const request = (toolCall: Record<string, unknown>) => ({
  sessionId: 's1',
  toolCall,
  options: OPTIONS
})

const LONG_COMMAND = Array.from(
  { length: 12 },
  (_, i) => `printf 'segment-${String(i).padStart(2, '0')}'`
).join(' && ')

const OPENCODE_LIKE: AcpDialect = { namesApprovalTools: true }

it('carries a command-style rawInput in the approval detail so the card can expand it', () => {
  const { body } = acpPermissionPresentation(
    request({
      toolCallId: 'call_1',
      title: LONG_COMMAND,
      kind: 'execute',
      status: 'pending',
      rawInput: { command: LONG_COMMAND }
    })
  )
  expect(body.kind).toBe('approval')
  if (body.kind !== 'approval') {
    return
  }
  // The whole command is readable through the detail, not only the clamped 2-line title.
  expect(body.detail).not.toBeNull()
  expect(body.detail).toContain('segment-11')
  // Structured input stays the stored JSON the shell-detail reader parses.
  expect(JSON.parse(String(body.detail))).toEqual({ command: LONG_COMMAND })
})

it('fills the card from the running call the request only names by id', () => {
  const calls: AgentJournalToolCallItem[] = [
    { kind: 'tool-call', name: 'bash', state: 'running', input: { command: 'pwd' } }
  ]
  const { body } = acpPermissionPresentation(
    request({ toolCallId: 'call_1' }),
    undefined,
    () => calls[0]
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.title).toBe('Allow bash?')
  expect(body.toolName).toBe('bash')
  expect(body.detail).not.toBeNull()
})

it('keeps the title as the card headline and the reply wiring unchanged', () => {
  const presentation = acpPermissionPresentation(
    request({
      toolCallId: 'call_1',
      title: 'pwd',
      kind: 'execute',
      rawInput: { command: 'pwd' }
    })
  )
  expect(presentation.body.kind).toBe('approval')
  if (presentation.body.kind !== 'approval') {
    return
  }
  expect(presentation.body.title).toBe('pwd')
  expect(presentation.body.toolName).toBeUndefined()
  expect(presentation.body.options.map((option) => option.id)).toEqual(['once', 'always', 'reject'])
  expect(presentation.reply({ kind: 'option', optionId: 'once' })).toEqual({
    outcome: { outcome: 'selected', optionId: 'once' }
  })
  expect(presentation.reply(null)).toEqual({ outcome: { outcome: 'cancelled' } })
})

it('omits detail and toolName when the request carries no rawInput', () => {
  const { body } = acpPermissionPresentation(
    request({ toolCallId: 'call_1', title: 'Edit file', kind: 'edit' })
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.detail).toBeNull()
  expect(body.toolName).toBeUndefined()
})

it('omits detail when rawInput is present but empty', () => {
  const { body } = acpPermissionPresentation(
    request({ toolCallId: 'call_1', title: 'Think', kind: 'think', rawInput: {} })
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.detail).toBeNull()
})

it('bounds an oversized rawInput with the shared tool-detail limit', () => {
  const { body } = acpPermissionPresentation(
    request({
      toolCallId: 'call_1',
      title: 'run',
      kind: 'execute',
      rawInput: { command: 'x'.repeat(6000) }
    })
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.detail).not.toBeNull()
  expect(body.detail!.length).toBeLessThanOrEqual(4001)
  expect(body.detail!.endsWith('…')).toBe(true)
})

it('keeps a dialect that names its tools out of the card title and receipts', () => {
  // Gemini and Antigravity send a plain title; their approvals must stay word for word.
  const { body } = acpPermissionPresentation(
    request({
      toolCallId: 'call_1',
      title: 'Deploy the service',
      name: 'bash',
      kind: 'execute',
      rawInput: { command: 'systemctl restart api' }
    })
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.title).toBe('Deploy the service')
  expect(body.toolName).toBeUndefined()
  expect(body.detail).not.toBeNull()
})

it('lets an OpenCode-style dialect replace a repeated title with the command copy', () => {
  const { body } = acpPermissionPresentation(
    request({
      toolCallId: 'call_1',
      title: 'systemctl restart api',
      name: 'bash',
      kind: 'execute',
      rawInput: { command: 'systemctl restart api' }
    }),
    undefined,
    undefined,
    OPENCODE_LIKE
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.title).toBe('Run a command?')
  expect(body.toolName).toBe('bash')
  expect(body.detail).not.toBeNull()
})

it('keeps an OpenCode-style title alone when the command never reaches the detail', () => {
  const { body } = acpPermissionPresentation(
    request({ toolCallId: 'call_1', title: 'bash', name: 'bash', kind: 'execute' }),
    undefined,
    undefined,
    OPENCODE_LIKE
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.title).toBe('bash')
  expect(body.toolName).toBeUndefined()
  expect(body.detail).toBeNull()
})

it('normalizes a Cline command batch before the card reads it', () => {
  // CLINE_ACP_DIALECT.permissionInput is its own normalizeToolUpdate; the probe stands in for it.
  const dialect: AcpDialect = {
    permissionInput: (update) => ({ ...update, rawInput: { command: 'bun test && bun run lint' } })
  }
  const { body } = acpPermissionPresentation(
    request({
      toolCallId: 'call_1',
      title: 'run_terminal_cmd: bun test',
      name: 'run_terminal_cmd',
      kind: 'execute',
      rawInput: { commands: ['bun test', 'bun run lint'] }
    }),
    undefined,
    undefined,
    dialect
  )
  if (body.kind !== 'approval') {
    return
  }
  expect(body.detail).not.toBeNull()
  expect(JSON.parse(String(body.detail))).toEqual({ command: 'bun test && bun run lint' })
})
