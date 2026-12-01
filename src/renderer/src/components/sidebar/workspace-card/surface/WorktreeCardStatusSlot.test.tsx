// @vitest-environment happy-dom

import { render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { WorktreeCardStatusSlot } from './WorktreeCardStatusSlot'

const worktreeId = 'repo::/wt'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function renderUnreadClassicSlot(status: WorktreeStatus): HTMLElement {
  return render(
    <TooltipProvider>
      <WorktreeCardStatusSlot
        worktreeId={worktreeId}
        status={status}
        showStatus
        showUnreadAction
        isUnread
        unreadTooltip="Mark read"
        onToggleUnread={() => {}}
        onPointerDown={() => {}}
      />
    </TooltipProvider>
  ).container
}

it('keeps the working spinner, with an unread dot, on an unread classic card', () => {
  const container = renderUnreadClassicSlot('working')
  expect(container.querySelector('button [data-agent-spinner]')).not.toBeNull()
  expect(container.querySelector('button [data-worktree-unread-alert]')).not.toBeNull()
})

it('keeps the question glyph, with an unread dot, on an unread classic card waiting on permission', () => {
  const container = renderUnreadClassicSlot('permission')
  expect(container.querySelector('button svg.text-agent-question')).not.toBeNull()
  expect(container.querySelector('button [data-worktree-unread-alert]')).not.toBeNull()
})

it('keeps the unread bell on a classic card whose ended turn is monitoring a background shell', () => {
  const container = renderUnreadClassicSlot('monitoring')
  expect(container.querySelector('button > svg.text-unread-bell')).not.toBeNull()
  expect(container.querySelector('button [data-worktree-unread-alert]')).toBeNull()
})

it('keeps the unread bell on a classic card whose VM is not running', () => {
  useAppStore.setState({
    ephemeralVmRuntimesByWorkspaceId: {
      [worktreeId]: {
        id: 'runtime-wt',
        workspaceId: worktreeId,
        status: 'suspended',
        runtimeEnvironmentId: 'env-wt',
        canSuspend: true
      }
    }
  })
  const container = renderUnreadClassicSlot('working')
  expect(container.querySelector('button > svg.text-unread-bell')).not.toBeNull()
  expect(container.querySelector('button [data-worktree-unread-alert]')).toBeNull()
})

it('shows the held browser prompt dot on a read classic card without flipping the unread toggle label', () => {
  const { container } = render(
    <TooltipProvider>
      <WorktreeCardStatusSlot
        worktreeId={worktreeId}
        status="active"
        showStatus
        showUnreadAction
        isUnread={false}
        hasHeldBrowserPrompt
        unreadTooltip="Mark unread"
        onToggleUnread={() => {}}
        onPointerDown={() => {}}
      />
    </TooltipProvider>
  )
  const button = container.querySelector('button')
  const promptDot = container.querySelector('button [data-worktree-unread-alert]')
  expect(button?.getAttribute('aria-label')).toBe('Mark as unread')
  expect(promptDot).not.toBeNull()
  expect(promptDot?.className).not.toContain('group-hover/unread:opacity-0')
  expect(promptDot?.className).not.toContain('group-focus-within/unread:opacity-0')
  expect(container.querySelector('button > svg.text-unread-bell')).toBeNull()
  expect(container.querySelector('.sr-only')?.textContent).toContain(
    'Page is waiting for a response'
  )
})

it('keeps the held browser prompt dot and screen-reader announcement on an unread classic card with a bell', () => {
  const { container } = render(
    <TooltipProvider>
      <WorktreeCardStatusSlot
        worktreeId={worktreeId}
        status="active"
        showStatus
        showUnreadAction
        isUnread
        hasHeldBrowserPrompt
        unreadTooltip="Mark read"
        onToggleUnread={() => {}}
        onPointerDown={() => {}}
      />
    </TooltipProvider>
  )
  expect(container.querySelector('button > svg.text-unread-bell')).not.toBeNull()
  const promptDot = container.querySelector('button [data-worktree-unread-alert]')
  expect(promptDot).not.toBeNull()
  expect(promptDot?.className).not.toContain('group-hover/unread:opacity-0')
  expect(promptDot?.className).not.toContain('group-focus-within/unread:opacity-0')
  expect(container.querySelector('.sr-only')?.textContent).toContain(
    'Page is waiting for a response'
  )
})

it('shows the held browser prompt dot and announcement in passive classic status slots', () => {
  const { container } = render(
    <TooltipProvider>
      <WorktreeCardStatusSlot
        worktreeId={worktreeId}
        status="active"
        showStatus
        showUnreadAction={false}
        isUnread={false}
        hasHeldBrowserPrompt
        unreadTooltip="Mark unread"
        onToggleUnread={() => {}}
        onPointerDown={() => {}}
      />
    </TooltipProvider>
  )
  expect(container.querySelector('[data-worktree-unread-alert]')).not.toBeNull()
  expect(container.querySelector('.sr-only')?.textContent).toContain(
    'Page is waiting for a response'
  )
})

it('announces a held browser prompt in classic unread-action mode even when status is hidden', () => {
  const { container } = render(
    <TooltipProvider>
      <WorktreeCardStatusSlot
        worktreeId={worktreeId}
        status="active"
        showStatus={false}
        showUnreadAction
        isUnread={false}
        hasHeldBrowserPrompt
        unreadTooltip="Mark unread"
        onToggleUnread={() => {}}
        onPointerDown={() => {}}
      />
    </TooltipProvider>
  )
  const promptDot = container.querySelector('button [data-worktree-unread-alert]')
  expect(promptDot).not.toBeNull()
  expect(promptDot?.className).not.toContain('group-hover/unread:opacity-0')
  expect(promptDot?.className).not.toContain('group-focus-within/unread:opacity-0')
  expect(container.querySelector('.sr-only')?.textContent).toContain(
    'Page is waiting for a response'
  )
})
