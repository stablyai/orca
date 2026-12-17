// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMemo } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentSessionCancelResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredSessionBackgroundTasksView } from '../../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import { NativeChatBackgroundTasksStatus } from './NativeChatBackgroundTasksStatus'
import { NativeChatWorkerDockFrame } from './dock/NativeChatWorkerDockFrame'
import { WorkerDockRowAction } from './dock/WorkerDockRowAction'
import type { WorkerDockRowView } from './dock/WorkerDockRow'
import { WorkerDockFeedLossesContext } from './dock/worker-dock-stop-check'
import {
  useStructuredSessionTaskStop,
  type StructuredSessionTaskStop
} from './use-structured-session-task-stop'

afterEach(cleanup)

const tasks: StructuredSessionBackgroundTasksView = {
  show: true,
  isMonitoring: true,
  tasks: [{ id: 'acp-task:sh_1', kind: 'command', description: 'Run the build', state: 'working' }],
  settledTasks: [],
  supportsStop: false,
  supportsDismiss: true,
  offersStopAll: false,
  incomplete: false
}
const DISMISS = 'Dismiss Command · Run the build'
const readLosses = () => 0

function Slot({
  sessionId,
  dismiss,
  capture
}: {
  sessionId: string
  dismiss: (taskId: string) => Promise<AgentSessionCancelResult | null>
  capture: { current: { sessionId: string; stop: StructuredSessionTaskStop } | null }
}) {
  const controller = useMemo(
    () => ({
      backgroundTasks: tasks,
      stopBackgroundTask: async () => null,
      dismissBackgroundTask: dismiss
    }),
    [dismiss]
  )
  const pressGuard = useMemo(() => ({ sessionId, readLosses }), [sessionId])
  const stop = useStructuredSessionTaskStop(sessionId, controller)
  capture.current = { sessionId, stop }
  return (
    <WorkerDockFeedLossesContext.Provider value={pressGuard}>
      <NativeChatBackgroundTasksStatus
        sessionId={sessionId}
        tasks={tasks.tasks}
        settledTasks={tasks.settledTasks}
        supportsTaskStop={tasks.supportsStop}
        supportsTaskDismiss={tasks.supportsDismiss}
        offersStopAll={tasks.offersStopAll}
        stoppingTaskIds={stop.stoppingTaskIds}
        stoppingAll={stop.stoppingAll}
        indicatorActive={tasks.isMonitoring}
        isVisible
        expanded
        onExpandedChange={() => {}}
        onStop={stop.onStop}
        onDismiss={stop.onDismiss}
      />
    </WorkerDockFeedLossesContext.Provider>
  )
}

function tree(
  sessionId: string,
  dismiss: (taskId: string) => Promise<AgentSessionCancelResult | null>,
  capture: { current: { sessionId: string; stop: StructuredSessionTaskStop } | null }
) {
  return (
    <TooltipProvider>
      <NativeChatWorkerDockFrame>
        <Slot sessionId={sessionId} dismiss={dismiss} capture={capture} />
      </NativeChatWorkerDockFrame>
    </TooltipProvider>
  )
}

it('skips a held Dismiss after the slot swaps to another chat with the same task handle', async () => {
  const dismissA = vi.fn<(taskId: string) => Promise<AgentSessionCancelResult | null>>(
    async () => null
  )
  const dismissB = vi.fn<(taskId: string) => Promise<AgentSessionCancelResult | null>>(
    () => new Promise(() => {})
  )
  const capture: { current: { sessionId: string; stop: StructuredSessionTaskStop } | null } = {
    current: null
  }
  const view = render(tree('chat-a', dismissA, capture))
  const dismiss = screen.getByRole('button', { name: DISMISS })
  fireEvent.pointerDown(dismiss, { button: 0, pointerId: 1 })
  view.rerender(tree('chat-b', dismissB, capture))
  fireEvent.pointerUp(dismiss, { button: 0, pointerId: 1 })
  fireEvent.click(dismiss, { detail: 1 })
  await act(async () => {})
  expect(dismissA).not.toHaveBeenCalled()
  expect(dismissB).not.toHaveBeenCalled()
  expect(capture.current?.sessionId).toBe('chat-b')
  expect(capture.current?.stop.stoppingTaskIds.size).toBe(0)
})

it('skips a row Dismiss callback whose chat is no longer current', async () => {
  const dismissA = vi.fn<(taskId: string) => Promise<AgentSessionCancelResult | null>>(
    async () => null
  )
  const dismissB = vi.fn<(taskId: string) => Promise<AgentSessionCancelResult | null>>(
    async () => null
  )
  const capture: { current: { sessionId: string; stop: StructuredSessionTaskStop } | null } = {
    current: null
  }
  const view = render(tree('chat-a', dismissA, capture))
  const stopA = capture.current!.stop
  view.rerender(tree('chat-b', dismissB, capture))
  await act(async () => stopA.onDismiss?.('acp-task:sh_1', 'chat-a'))
  expect(dismissA).not.toHaveBeenCalled()
  expect(dismissB).not.toHaveBeenCalled()
  expect(capture.current?.stop.stoppingTaskIds.size).toBe(0)
})

it('cancels a held command press when the chat slot swaps without a feed', () => {
  const onAction = vi.fn()
  const row: WorkerDockRowView = {
    id: 'command-row',
    dispatchId: 'command-row',
    source: 'chat-a',
    kind: 'command',
    name: 'Command',
    title: 'Run the build',
    model: null,
    state: 'running',
    changedAt: null,
    startedAt: null,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: false,
    dismissible: true,
    ownerActionsAvailable: true
  }
  const Host = ({ sessionId }: { sessionId: string }) => {
    const guard = useMemo(() => ({ sessionId, readLosses }), [sessionId])
    return (
      <TooltipProvider>
        <WorkerDockFeedLossesContext.Provider value={guard}>
          <WorkerDockRowAction row={row} pending={false} onAction={onAction} />
        </WorkerDockFeedLossesContext.Provider>
      </TooltipProvider>
    )
  }
  const view = render(<Host sessionId="chat-a" />)
  const dismiss = screen.getByRole('button', { name: DISMISS })
  fireEvent.pointerDown(dismiss, { button: 0, pointerId: 1 })
  view.rerender(<Host sessionId="chat-b" />)
  fireEvent.pointerUp(dismiss, { button: 0, pointerId: 1 })
  fireEvent.click(dismiss, { detail: 1 })
  expect(onAction).not.toHaveBeenCalled()
  fireEvent.pointerDown(dismiss, { button: 0, pointerId: 2 })
  fireEvent.pointerUp(dismiss, { button: 0, pointerId: 2 })
  fireEvent.click(dismiss, { detail: 1 })
  expect(onAction).toHaveBeenCalledWith(row, 'dismiss')

  // A -> B -> A round-trip while holding must stay cancelled even after returning to chat-a.
  onAction.mockClear()
  view.rerender(<Host sessionId="chat-a" />)
  fireEvent.pointerDown(dismiss, { button: 0, pointerId: 3 })
  view.rerender(<Host sessionId="chat-b" />)
  view.rerender(<Host sessionId="chat-a" />)
  fireEvent.pointerUp(dismiss, { button: 0, pointerId: 3 })
  fireEvent.click(dismiss, { detail: 1 })
  expect(onAction).not.toHaveBeenCalled()
})

it('dismisses the command for the session that owns the row', async () => {
  let resolveDismiss: (value: AgentSessionCancelResult | null) => void = () => {}
  const dismissA = vi.fn<(taskId: string) => Promise<AgentSessionCancelResult | null>>(
    () => new Promise((resolve) => (resolveDismiss = resolve))
  )
  const capture: { current: { sessionId: string; stop: StructuredSessionTaskStop } | null } = {
    current: null
  }
  render(tree('chat-a', dismissA, capture))
  fireEvent.click(screen.getByRole('button', { name: DISMISS }))
  await act(async () => {})
  expect(dismissA).toHaveBeenCalledWith('acp-task:sh_1')
  expect(capture.current?.stop.stoppingTaskIds.has('acp-task:sh_1')).toBe(true)
  expect(capture.current?.stop.dismissingTaskIds?.has('acp-task:sh_1')).toBe(true)
  await act(async () => resolveDismiss(null))
  expect(capture.current?.stop.stoppingTaskIds.size).toBe(0)
  expect(capture.current?.stop.dismissingTaskIds?.size).toBe(0)
})

it('shows Dismissing… instead of Stopping… while Dismiss is pending, and keeps Stopping… for Stop', async () => {
  const base: WorkerDockRowView = {
    id: 'command-row',
    dispatchId: 'command-row',
    source: 'chat-a',
    kind: 'command',
    name: 'Command',
    title: 'Run the build',
    model: null,
    state: 'running',
    changedAt: null,
    startedAt: null,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: false,
    dismissible: true,
    ownerActionsAvailable: true
  }
  const view = render(
    <TooltipProvider delayDuration={0}>
      <WorkerDockRowAction row={base} pending onAction={() => {}} />
    </TooltipProvider>
  )
  const dismissButton = screen.getByRole('button', {
    name: 'Dismiss Command · Run the build unavailable · Dismissing…'
  })
  expect(dismissButton).toHaveAttribute('aria-disabled', 'true')
  fireEvent.pointerMove(dismissButton)
  fireEvent.mouseEnter(dismissButton)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Dismissing…')
  expect(screen.queryByText('Stopping…')).toBeNull()
  view.unmount()

  render(
    <TooltipProvider delayDuration={0}>
      <WorkerDockRowAction
        row={{ ...base, stoppable: true, dismissible: false }}
        pending
        onAction={() => {}}
      />
    </TooltipProvider>
  )
  const stopButton = screen.getByRole('button', {
    name: 'Stop Command · Run the build unavailable · Stopping…'
  })
  fireEvent.pointerMove(stopButton)
  fireEvent.mouseEnter(stopButton)
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Stopping…')
})
