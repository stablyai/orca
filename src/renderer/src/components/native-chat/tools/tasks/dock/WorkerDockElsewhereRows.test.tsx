// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { WorkerDockRoster } from './WorkerDockRoster'
import type { WorkerDockRowView } from './WorkerDockRow'

afterEach(cleanup)

const worker: WorkerDockRowView = {
  id: 'home/source/worker/a',
  dispatchId: 'attempt-a',
  source: 'source',
  kind: 'worker',
  name: 'Worker a',
  title: 'Review change a',
  model: null,
  state: 'running',
  changedAt: 100,
  startedAt: 0,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: true,
  ownerActionsAvailable: true
}

function divider(own: readonly WorkerDockRowView[]): boolean {
  render(
    <TooltipProvider>
      <div data-native-chat-root="">
        <WorkerDockRoster
          identities={own}
          rows={new Map(own.map((row) => [row.id, row]))}
          visible
          expanded
          onExpandedChange={() => {}}
          pending={new Set()}
          onOpen={() => {}}
          onAction={() => {}}
          onClearAll={() => {}}
          elsewhere={[{ source: 'other', sessionId: 'other', workspaceId: 'w', running: 2 }]}
        />
      </div>
    </TooltipProvider>
  )
  const group = document.querySelector('[data-worker-dock-elsewhere]')
  expect(group).not.toBeNull()
  return group!.classList.contains('border-t')
}

it('draws the Other chats divider only below this chat’s own rows', () => {
  expect(divider([])).toBe(false)
  cleanup()
  expect(divider([worker])).toBe(true)
})
