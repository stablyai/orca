// The start button on task detail screens: closed, its menu open with and without a selected workspace, and chat as the main action.
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { TaskStartSource } from '@/lib/work-items/task-start-prompt'
import { TaskStartSplitButton } from './task-start-menu'

const source: TaskStartSource = {
  provider: 'github',
  type: 'issue',
  number: 42,
  title: 'Fix the flaky retry test',
  url: 'https://github.com/example/repo/issues/42'
}

function openMenu(frame: HTMLElement): void {
  const trigger = frame.querySelector<HTMLElement>('[aria-label="More start options"]')
  trigger?.focus()
  trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

function Frame({ primary }: { primary?: 'workspace' | 'chat' }): React.JSX.Element {
  return (
    <div className="flex h-48 justify-end bg-background p-4">
      <TaskStartSplitButton
        source={source}
        label="Start workspace"
        ariaLabel="Start workspace"
        onStartWorkspace={() => {}}
        primary={primary}
      />
    </div>
  )
}

export const closed = defineFixture({
  width: 360,
  store: { activeWorktreeId: 'fixture-workspace' },
  render: () => <Frame />
})

export const menuOpen = defineFixture({
  width: 360,
  store: { activeWorktreeId: 'fixture-workspace' },
  render: () => <Frame />,
  interact: openMenu
})

export const menuOpenNoWorkspace = defineFixture({
  width: 360,
  store: { activeWorktreeId: null },
  render: () => <Frame />,
  interact: openMenu
})

export const chatPrimary = defineFixture({
  width: 360,
  store: { activeWorktreeId: 'fixture-workspace' },
  render: () => <Frame primary="chat" />,
  interact: openMenu
})
