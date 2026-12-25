// @vitest-environment happy-dom
import { render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { StructuredSessionBackgroundTasksView } from '../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type * as SheetContext from './native-chat-subagent-sheet-context'
import { NativeChatSubagentSheetLayer } from './NativeChatSubagentSheetLayer'
import { useStructuredNativeChatSubagents } from './use-structured-native-chat-subagents'

const strip = vi.hoisted(() => ({ renders: 0 }))
const waiting = vi.hoisted(() => ({ writes: 0, notices: 0 }))

vi.mock('./native-chat-subagent-sheet-context', async (importOriginal) => {
  const original = await importOriginal<typeof SheetContext>()
  return {
    ...original,
    createNativeChatWaitingSubagents: (initial?: readonly string[]) => {
      const store = original.createNativeChatWaitingSubagents(initial)
      store.subscribe(() => waiting.notices++)
      return {
        ...store,
        replace: (agentIds: readonly string[]) => {
          waiting.writes++
          store.replace(agentIds)
        }
      }
    }
  }
})

vi.mock('../tools/tasks/NativeChatBackgroundTasksStatus', () => ({
  NativeChatBackgroundTasksStatus: () => {
    strip.renders++
    return null
  }
}))

const RUNNING: StructuredSessionBackgroundTasksView = {
  show: true,
  isMonitoring: true,
  tasks: [{ id: 'task-1', kind: 'agent', description: 'Explore', state: 'working' }],
  settledTasks: [],
  supportsStop: true,
  offersStopAll: true,
  incomplete: false
}

// The session holds its target across updates; tests are not compiled, so keep it stable here.
const LOCAL = { kind: 'local' } as const
const NO_CLEARS = { clears: 0 }

/** A structured chat as its session mounts it: each update builds a new controller. */
function Chat(_props: { update: number }) {
  const subagents = useStructuredNativeChatSubagents({
    sessionId: 'session-1',
    target: LOCAL,
    paneKey: 'tab_chat:pane',
    isVisible: true,
    controller: {
      backgroundTasks: RUNNING,
      stopBackgroundTask: async () => null,
      prompts: [],
      awaitingPromptAuthority: false,
      epoch: null,
      contextClear: NO_CLEARS
    }
  })
  return subagents.chip
}

it('keeps the agents strip still while its session updates and its work does not change', () => {
  const view = render(<Chat update={0} />)
  expect(strip.renders).toBe(1)
  for (let update = 1; update <= 50; update++) {
    view.rerender(<Chat update={update} />)
  }
  expect(strip.renders).toBe(1)
  view.unmount()
})

function ask(agentId?: string): StructuredPromptItem {
  return {
    itemId: `ask-${agentId ?? 'main'}`,
    ...(agentId ? { agentId } : {}),
    revision: 0,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'question',
      question: 'Continue?',
      options: [],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function Layer({
  prompts,
  unconfirmed = false
}: {
  prompts: StructuredPromptItem[]
  unconfirmed?: boolean
}) {
  const { layer } = useStructuredNativeChatSubagents({
    sessionId: 'session-1',
    target: LOCAL,
    paneKey: 'tab_chat:pane',
    isVisible: false,
    controller: {
      backgroundTasks: RUNNING,
      stopBackgroundTask: async () => null,
      prompts,
      awaitingPromptAuthority: unconfirmed,
      epoch: null,
      contextClear: NO_CLEARS
    }
  })
  return <NativeChatSubagentSheetLayer {...layer}>{null}</NativeChatSubagentSheetLayer>
}

// Guards PR #80102: a new list on every streamed update rewrote the waiting store each time.
it('writes the waiting store only when who waits changes, and clears it once', () => {
  const view = render(<Layer prompts={[]} />)
  expect(waiting).toEqual({ writes: 1, notices: 0 })
  for (let update = 0; update < 50; update++) {
    view.rerender(<Layer prompts={[]} />)
  }
  view.rerender(<Layer prompts={[ask()]} />)
  view.rerender(<Layer prompts={[ask('a1')]} unconfirmed />)
  expect(waiting).toEqual({ writes: 1, notices: 0 })

  for (let update = 0; update < 50; update++) {
    view.rerender(<Layer prompts={[ask('a1')]} />)
  }
  expect(waiting).toEqual({ writes: 2, notices: 1 })
  for (let update = 0; update < 50; update++) {
    view.rerender(<Layer prompts={[ask('a1'), ask(), ask('a2')]} />)
  }
  expect(waiting).toEqual({ writes: 3, notices: 2 })
  for (let update = 0; update < 50; update++) {
    view.rerender(<Layer prompts={[]} />)
  }
  expect(waiting).toEqual({ writes: 4, notices: 3 })
})
