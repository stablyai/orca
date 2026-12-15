// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../shared/clipboard/clipboard-text'
import { TooltipProvider } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import { ActivityThreadVirtualRow } from './activity-thread-virtual-row'

const { toastError, toastSuccess } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess }
}))

const ipcWrapped = (message: string): Error =>
  new Error(`Error invoking remote method 'clipboard:writeText': Error: ${message}`)

const worktree = makeWorktree({ id: 'workspace', repoId: 'repo', path: '/repo/worktree' })
const thread: AgentPaneThread = {
  paneKey: 'terminal:first-leaf',
  paneTitle: 'Inspect activity',
  worktree,
  repo: null,
  tab: makeTab({ id: 'terminal', worktreeId: worktree.id, title: 'Activity tab' }),
  agentType: 'codex',
  currentAgentState: null,
  currentAgentEntry: null,
  responsePreview: '',
  latestTimestamp: 1,
  latestEvent: null,
  events: [],
  unread: false
}

const noAction = () => {}

function openMenuAndClick(itemLabel: string): void {
  render(
    <ActivityThreadVirtualRow
      item={{ type: 'thread', thread, groupKey: 'all' }}
      collapsed={false}
      onToggleGroup={noAction}
      selectedPaneKey={null}
      multiSelectedKeys={new Set()}
      onSelectThread={noAction}
      onOpenThread={noAction}
      getContextMenuTargets={() => [thread]}
      onJumpToWorkspace={noAction}
      onMarkThreadRead={noAction}
      onMarkThreadUnread={noAction}
      onMarkThreadsRead={noAction}
      onMarkThreadsUnread={noAction}
      canJumpToWorkspace={() => true}
      canMarkThreadUnread={() => true}
      compactMode={false}
      showJumpAction
      groupBy="none"
    />,
    { wrapper: TooltipProvider }
  )
  fireEvent.contextMenu(screen.getByRole('listitem'), { button: 2, clientX: 25, clientY: 15 })
  fireEvent.click(screen.getByRole('menuitem', { name: itemLabel }))
}

const copyPathLabel = (): string =>
  translate('auto.components.activity.ActivityThreadContextMenu.copyPath', 'Copy Path')
const copyTitleLabel = (): string =>
  translate('auto.components.activity.ActivityThreadContextMenu.copyTitle', 'Copy Title')

describe('ActivityThreadContextMenu clipboard copy', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    Reflect.set(window, 'api', { ui: { writeClipboardText } })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'api')
    vi.clearAllMocks()
  })

  it('toasts a failed Copy Path without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))

    openMenuAndClick(copyPathLabel())

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", { description: undefined })
    )
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('/repo/worktree')
    expect(toastSuccess).not.toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('explains a too-large Copy Title through the IPC wrapper', async () => {
    writeClipboardText.mockRejectedValue(ipcWrapped(CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR))

    openMenuAndClick(copyTitleLabel())

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
        description: 'The text is too large to copy.'
      })
    )
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('Inspect activity')
  })

  it('copies the thread title without a failure toast when the write succeeds', async () => {
    openMenuAndClick(copyTitleLabel())

    await waitFor(() =>
      expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith('Inspect activity')
    )
    expect(toastError).not.toHaveBeenCalled()
    expect(toastSuccess).not.toHaveBeenCalled()
  })
})
