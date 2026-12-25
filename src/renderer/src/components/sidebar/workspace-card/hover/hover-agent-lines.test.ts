import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { makeTerminalTab } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import { chatRequest, getHoverAgentLines } from './hover-agent-lines'

const NOW = 1_800_000_000_000
const TITLE = 'Move billing emails to the new queue'

function row(
  name: string,
  state: DashboardAgentRow['state'],
  entry: Partial<DashboardAgentRow['entry']> = {},
  extra: Partial<DashboardAgentRow> = {}
): DashboardAgentRow {
  const paneKey = `tab-${name}:00000000-0000-4000-8000-000000000000`
  return {
    paneKey,
    agentType: 'claude',
    state,
    startedAt: NOW - 60_000,
    tab: makeTerminalTab(`tab-${name}`, 'w', name),
    entry: {
      paneKey,
      state: state === 'working' ? 'working' : state === 'waiting' ? 'waiting' : 'done',
      prompt: TITLE,
      stateStartedAt: NOW - 60_000,
      updatedAt: NOW,
      stateHistory: [],
      ...entry
    },
    ...extra
  }
}

const lines = (rows: DashboardAgentRow[]) =>
  getHoverAgentLines(rows, TITLE, NOW, translate).map(({ row: { tab }, kind, text }) => [
    tab.id,
    kind,
    text
  ])

describe('getHoverAgentLines', () => {
  it('lists agents that need you, then failed and working ones by newest', () => {
    expect(
      lines([
        row('finished', 'done', { lastAssistantMessage: 'All done' }),
        row('idle', 'idle'),
        row('child', 'working', {}, { rowSource: 'subagent' }),
        row('old', 'working', {}, { startedAt: NOW - 900_000 }),
        row('failed', 'done', {
          mainAgent: {
            state: 'done',
            outcome: 'failure',
            failure: { error: 'rate_limit', message: 'Usage limit' },
            stateStartedAt: NOW
          }
        }),
        row('asks', 'waiting', {}, { startedAt: NOW - 9_000_000 })
      ]).map(([id, kind]) => [id, kind])
    ).toEqual([
      ['tab-asks', 'needs-you'],
      ['tab-failed', 'failed'],
      ['tab-old', 'working']
    ])
  })

  it('shows the question itself, over the tool that asked it', () => {
    const interactivePrompt = JSON.stringify({
      questions: [{ question: 'Send the waiting emails?', options: [{ label: 'Yes' }] }]
    })
    expect(
      lines([row('asks', 'waiting', { toolName: 'AskUserQuestion', interactivePrompt })])
    ).toEqual([['tab-asks', 'needs-you', 'Send the waiting emails?']])
  })

  it('drops a shell tool’s name from the step and keeps any other', () => {
    expect(
      lines([
        row('shell', 'working', { toolName: 'Bash', toolInput: 'pnpm test upload' }),
        row('edit', 'working', { toolName: 'Edit', toolInput: 'src/table.tsx' })
      ])
    ).toEqual([
      ['tab-shell', 'working', 'pnpm test upload'],
      ['tab-edit', 'working', 'Edit: src/table.tsx']
    ])
  })

  it('says why an agent failed only from the failure, never from its last message', () => {
    const failed = (failure: { error: string; message?: string }) =>
      row('failed', 'done', {
        lastAssistantMessage: 'I will read the file next',
        mainAgent: { state: 'done', outcome: 'failure', failure, stateStartedAt: NOW }
      })
    expect(lines([failed({ error: 'rate_limit', message: 'Usage limit reached' })])[0][2]).toBe(
      'Usage limit reached'
    )
    expect(lines([failed({ error: 'rate_limit' })])[0][2]).toBeNull()
  })

  it('falls back to the agent’s own task, but never repeats the card title', () => {
    expect(lines([row('same', 'working')])[0][2]).toBeNull()
    expect(lines([row('own', 'working', { prompt: 'Check the retry limit' })])[0][2]).toBe(
      'Check the retry limit'
    )
  })

  it('names the command or file a terminal agent asks to use', () => {
    const asks = (tool: string, summary: string, toolInput = summary) =>
      row('asks', 'waiting', {
        toolName: tool,
        toolInput,
        interactivePrompt: JSON.stringify({ approval: { tool, summary } })
      })
    expect(lines([asks('Bash', 'pnpm build')])[0][2]).toBe('Allow Bash? pnpm build')
    expect(lines([asks('Write', '{"file_path":"src/a.ts"}', 'src/a.ts')])[0][2]).toBe(
      'Allow Write? src/a.ts'
    )
  })

  it('skips blank questions', () => {
    const questions = ['  ', 'Which region?'].map((question) => ({
      question,
      options: [{ label: 'EU' }]
    }))
    const asks = (count: number) =>
      row('asks', 'waiting', {
        interactivePrompt: JSON.stringify({ questions: questions.slice(0, count) })
      })
    expect(lines([asks(2)])[0][2]).toBe('Which region?')
    expect(lines([asks(1)])[0][2]).toBeNull()
  })

  it('never shows an older message or task as the question', () => {
    const earlier = { lastAssistantMessage: 'I read the file.', prompt: 'Check the retry limit' }
    expect(lines([row('asks', 'waiting', earlier)])[0][2]).toBeNull()
  })
})

it('says what a chat waits on, whichever way its provider names it', () => {
  const summary = {
    sessionId: 's',
    workspaceId: 'w',
    agent: 'claude',
    status: 'attention'
  } as const
  const base = { ...summary, latestPrompt: '', updatedAt: 1 }
  const approval = (tool: string, input?: string) =>
    chatRequest({ ...base, awaitsApproval: { tool, ...(input ? { input } : {}) } })
  expect(chatRequest({ ...base, awaitsBlockingQuestion: { text: 'Which region?' } })).toBe(
    'Which region?'
  )
  expect(approval('Bash', 'pnpm build')).toBe('Allow Bash? pnpm build')
  expect(approval('Run a command?', 'pnpm build')).toBe('Run a command? pnpm build')
  expect(approval('ExitPlanMode')).toBe('Review proposed plan')
  expect(chatRequest(base)).toBeNull()
})
