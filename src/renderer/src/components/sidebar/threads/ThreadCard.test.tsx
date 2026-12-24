// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { THREADS } from '../../activity/sidebar/activity-inbox-v1-data-fixture'
import { ThreadCard, ThreadDoneButton } from './ThreadCard'

afterEach(cleanup)

it('names the thread, its action and its state for screen readers', () => {
  render(
    <TooltipProvider>
      {THREADS.map((thread) => (
        <ThreadCard
          key={thread.paneKey}
          thread={thread}
          selected={false}
          open={() => {}}
          action={
            <ThreadDoneButton
              done={false}
              label="Move to Done"
              title={thread.paneTitle}
              onClick={() => {}}
            />
          }
        />
      ))}
    </TooltipProvider>
  )
  const names = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))
  expect(names).toEqual(
    expect.arrayContaining([
      'Flaky terminal resize test, Claude, orca · terminal-resize, Agent finished · Unread',
      'Settings copy to sentence case, Gemini, orca · ui-polish, Agent finished',
      'Mobile tabs package, Codex, orca · mobile-tabs, Waiting for input',
      'Audit the lockfile, Codex, orca · lockfile-audit, Failed',
      'Move to Done: Flaky terminal resize test'
    ])
  )
})
