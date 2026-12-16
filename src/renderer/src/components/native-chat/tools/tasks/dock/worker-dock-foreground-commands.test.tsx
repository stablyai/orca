// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentSessionBackgroundTask } from '../../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import type { StructuredSessionRunningCommand } from '../../../../../../../shared/agent-session/view/structured-session-foreground-commands'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import { useForegroundCommandPresence } from '../use-foreground-command-presence'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const own = (
  id: string,
  title: string,
  titleIsCommand = false
): StructuredSessionRunningCommand => ({
  id,
  title,
  titleIsCommand,
  startedAt: 0
})
const BUILD = own('call-build', 'Build the app')
const TEST = own('call-test', 'npm test', true)
const LINT = own('call-lint', 'npm run lint', true)
const DEV: AgentSessionBackgroundTask = {
  id: 'task-dev',
  kind: 'command',
  description: 'npm run dev',
  state: 'working',
  startedAt: 0,
  stoppable: true
}
const NO_STOPS = new Set<string>()
const NO_TASKS: AgentSessionBackgroundTask[] = []

/** The island as a chat draws it: the presence hook feeding the dock, beside the message box. */
function Island({
  commands,
  live = true,
  tasks = NO_TASKS
}: {
  commands: readonly StructuredSessionRunningCommand[]
  live?: boolean
  tasks?: AgentSessionBackgroundTask[]
}) {
  const [expanded, setExpanded] = useState(false)
  const shown = useForegroundCommandPresence(commands, {
    live,
    visible: true,
    movedToBackground: () => false
  })
  return (
    <TooltipProvider>
      <div data-native-chat-root="">
        <NativeChatBackgroundTasksStatus
          sessionId="session-1"
          tasks={tasks}
          settledTasks={[]}
          foregroundCommands={shown}
          supportsTaskStop
          offersStopAll={false}
          stoppingTaskIds={NO_STOPS}
          stoppingAll={false}
          indicatorActive
          isVisible
          expanded={expanded}
          onExpandedChange={setExpanded}
          onStop={() => {}}
        />
        <textarea data-native-chat-prompt-editor="" aria-label="Message" />
      </div>
    </TooltipProvider>
  )
}

const pill = () => document.querySelector<HTMLElement>('[data-worker-dock-pill]')
const chip = () => pill()?.textContent ?? null
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
// The interaction tests let the fake clock follow real time too: Testing Library's async wrapper
// drains on a timer of its own.
function user() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
}
const row = (name: RegExp) => screen.getByRole('group', { name })

it('shows nothing before a second, joins a second command at once and bridges a chain', () => {
  vi.useFakeTimers()
  const view = render(<Island commands={[]} />)
  view.rerender(<Island commands={[BUILD]} />)
  wait(999)
  expect(pill()).toBeNull()
  wait(1)
  expect(chip()).toContain('1 command running')

  view.rerender(<Island commands={[BUILD, TEST]} />)
  expect(chip()).toContain('2 commands running')

  view.rerender(<Island commands={[]} />)
  wait(599)
  expect(chip()).toContain('2 commands running')
  view.rerender(<Island commands={[LINT]} />)
  expect(chip()).toContain('1 command running')

  view.rerender(<Island commands={[]} />)
  wait(600)
  expect(pill()).toBeNull()
})

it('clears at once when the turn ends', () => {
  vi.useFakeTimers()
  const view = render(<Island commands={[BUILD]} />)
  wait(1_000)
  expect(chip()).toContain('1 command running')
  view.rerender(<Island commands={[]} live={false} />)
  expect(pill()).toBeNull()
})

it('opens and closes on click, and a foreground row opens nothing', async () => {
  const pointer = user()
  render(<Island commands={[BUILD, TEST]} tasks={[DEV]} />)
  wait(1_000)
  expect(chip()).toMatch(/2 commands running\W+1 background command/)

  await pointer.click(pill()!)
  expect(pill()).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('button', { name: /^npm run dev.*In background/ })).toBeInTheDocument()
  await pointer.click(row(/^Build the app/))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(pill()).toHaveAttribute('aria-expanded', 'true')

  await pointer.click(pill()!)
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
})

it('Tab reaches the pill, Enter opens, arrows walk the rows, Escape closes back to the pill', async () => {
  const keys = user()
  render(<Island commands={[BUILD, TEST]} tasks={[DEV]} />)
  wait(1_000)
  await keys.tab()
  expect(document.activeElement).toBe(pill())
  await keys.keyboard('{Enter}')
  expect(pill()).toHaveAttribute('aria-expanded', 'true')

  await keys.keyboard('{ArrowUp}')
  wait(50)
  expect(document.activeElement).toBe(row(/^Build the app/))
  await keys.keyboard('{ArrowDown}')
  wait(50)
  expect(document.activeElement).toBe(row(/^npm test/))
  // happy-dom cannot parse the escaped selector of a provider row's id, so the walk stays on the
  // main agent's rows here.
  await keys.keyboard('{ArrowUp}')
  wait(50)
  expect(document.activeElement).toBe(row(/^Build the app/))

  await keys.keyboard('{Escape}')
  expect(pill()).toHaveAttribute('aria-expanded', 'false')
  expect(document.activeElement).toBe(pill())
})

it('hands focus to the next row when a command ends, then to the message box with the pill', async () => {
  const pointer = user()
  const view = render(<Island commands={[BUILD, TEST]} />)
  wait(1_000)
  await pointer.click(pill()!)
  act(() => row(/^Build the app/).focus())

  view.rerender(<Island commands={[TEST]} />)
  expect(document.activeElement).toBe(row(/^npm test/))

  view.rerender(<Island commands={[]} live={false} />)
  await act(async () => {})
  expect(pill()).toBeNull()
  expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' }))
})
