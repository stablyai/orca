// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkerDockElsewhereEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'

afterEach(cleanup)

const chats: WorkerDockElsewhereEntry[] = Array.from({ length: 7 }, (_, index) => ({
  source: `chat-${index + 1}`,
  sessionId: `chat-${index + 1}`,
  workspaceId: 'workspace-1',
  running: 1,
  title: `Chat ${index + 1}`
}))

it('lists every other chat in the open card, and the last one opens its chat', () => {
  const onOpenElsewhere = vi.fn()
  render(
    <TooltipProvider>
      <NativeChatBackgroundTasksStatus
        sessionId="session-1"
        tasks={[]}
        settledTasks={[]}
        supportsTaskStop
        offersStopAll={false}
        stoppingTaskIds={new Set()}
        stoppingAll={false}
        indicatorActive
        isVisible
        expanded
        onExpandedChange={() => {}}
        onStop={() => {}}
        workerRows={new Map()}
        workerIdentities={[]}
        elsewhere={chats}
        onOpenElsewhere={onOpenElsewhere}
      />
    </TooltipProvider>
  )
  const rows = [
    ...document.querySelectorAll<HTMLElement>(
      '[data-worker-dock-elsewhere] [data-worker-dock-open]'
    )
  ]
  expect(rows.map((row) => row.textContent)).toEqual(
    chats.map((chat) => expect.stringContaining(chat.title!))
  )
  fireEvent.click(rows[6]!)
  expect(onOpenElsewhere).toHaveBeenCalledWith(chats[6], rows[6])
})
