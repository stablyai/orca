// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { NativeChatSubagentEntry } from '../../../../../shared/native-chat/native-chat-types'
import { NativeChatSubagentRun } from './NativeChatSubagentRun'
import { NativeChatSubagentSheetLayer } from './NativeChatSubagentSheetLayer'
import { useStructuredNativeChatSubagents } from './use-structured-native-chat-subagents'

const LOCAL = { kind: 'local' } as const
const DOCS: NativeChatSubagentEntry = { id: 'a1', label: 'docs', state: 'working' }
const TESTS: NativeChatSubagentEntry = { id: 'a2', label: 'tests', state: 'working' }

function prompt(itemId: string, agentId: string): StructuredPromptItem {
  return {
    itemId,
    agentId,
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'approval',
      title: 'Run a command',
      detail: null,
      options: [],
      resolution: {
        state: 'pending',
        selectedOptionId: null,
        resolvedBy: null,
        resolvedAt: null
      }
    }
  }
}

function Chat({
  agents,
  prompts,
  unconfirmed = false,
  epoch = 'epoch-1'
}: {
  agents: NativeChatSubagentEntry[]
  prompts: StructuredPromptItem[]
  unconfirmed?: boolean
  epoch?: string
}) {
  const { layer } = useStructuredNativeChatSubagents({
    sessionId: 'session-1',
    target: LOCAL,
    paneKey: 'tab:pane',
    isVisible: false,
    controller: {
      backgroundTasks: {
        show: false,
        isMonitoring: false,
        tasks: [],
        settledTasks: [],
        supportsStop: false,
        offersStopAll: false,
        incomplete: false
      },
      stopBackgroundTask: async () => null,
      prompts,
      awaitingPromptAuthority: unconfirmed,
      epoch,
      contextClear: { clears: 0 }
    }
  })
  return (
    <NativeChatSubagentSheetLayer {...layer}>
      <NativeChatSubagentRun block={{ type: 'subagent-group', groupId: 'turn-1', agents }} />
    </NativeChatSubagentSheetLayer>
  )
}

afterEach(cleanup)

it('says a fold needs you only while one same subagent is both working and waiting', () => {
  const waiting = [prompt('p1', 'a1')]
  const view = render(<Chat agents={[DOCS, TESTS]} prompts={waiting} />)
  expect(screen.getByRole('button')).toHaveAccessibleName('Kicked off 2 subagents, Needs you')

  view.rerender(<Chat agents={[{ ...DOCS, state: 'failed' }, TESTS]} prompts={waiting} />)
  expect(screen.getByRole('button')).toHaveAccessibleName(
    'Kicked off 2 subagents, 1 working +1 failed'
  )
})

it('counts every open prompt until its subagent has none, the host is unconfirmed or the chat is replaced', () => {
  const mine = [prompt('p1', 'other'), prompt('p2', 'a1'), prompt('p3', 'a1')]
  const view = render(<Chat agents={[DOCS]} prompts={mine} />)
  expect(screen.getByText('Needs you')).toBeInTheDocument()
  view.rerender(<Chat agents={[DOCS]} prompts={mine.slice(0, 2)} />)
  expect(screen.getByText('Needs you')).toBeInTheDocument()

  view.rerender(<Chat agents={[DOCS]} prompts={mine} unconfirmed />)
  expect(screen.getByText('Working')).toBeInTheDocument()
  view.rerender(<Chat agents={[DOCS]} prompts={mine} />)
  expect(screen.getByText('Needs you')).toBeInTheDocument()

  view.rerender(<Chat agents={[DOCS]} prompts={[]} epoch="epoch-2" />)
  expect(screen.getByText('Working')).toBeInTheDocument()
})
