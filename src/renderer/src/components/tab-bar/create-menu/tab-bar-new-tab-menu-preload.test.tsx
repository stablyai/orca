// @vitest-environment happy-dom
import { DndContext } from '@dnd-kit/core'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdChatProgramFacts } from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import TabBar from '../TabBar'

vi.mock(
  '@/lib/agent-session/launch/inventory/host-chat-program-acquisition',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    holdChatProgramFacts: vi.fn(() => ({
      catalog: Promise.resolve(),
      first: () => Promise.resolve(),
      release: () => {}
    }))
  })
)

const noop = (): void => {}

beforeEach(() => {
  vi.stubGlobal('api', {
    ...window.api,
    preflight: { ...window.api?.preflight, detectAgents: vi.fn(async () => []) }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.mocked(holdChatProgramFacts).mockClear()
})

// #81992: the + menu's agent check only started on hover or focus, so the first click after launch
// could open the menu before the check finished and show loading rows instead of the agents.
it('starts the new-tab agent check after the tab bar mounts, before any hover', async () => {
  vi.useFakeTimers()
  render(
    <DndContext>
      <TabBar
        tabs={[]}
        activeTabId={null}
        activeTabType="terminal"
        worktreeId="wt-1"
        groupId="group-1"
        expandedPaneByTabId={{}}
        showAgentLaunchItems
        onActivate={noop}
        onClose={noop}
        onCloseOthers={noop}
        onCloseToRight={noop}
        onCloseToLeft={noop}
        onNewTerminalTab={noop}
        onNewBrowserTab={noop}
        onNewFileTab={noop}
        onOpenFileTab={noop}
        onOpenEntry={async () => {}}
        onSetCustomTitle={noop}
        onSetTabColor={noop}
        onTogglePaneExpand={noop}
      />
    </DndContext>
  )
  expect(holdChatProgramFacts).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(2_500)
  expect(holdChatProgramFacts).toHaveBeenCalled()
})
