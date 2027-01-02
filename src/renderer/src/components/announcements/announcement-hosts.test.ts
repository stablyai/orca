// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RemoteAnnouncement } from '#shared/announcements/remote-announcement'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import { setSetupScriptPromptVisible } from '@/components/sidebar/setup-script-prompts/setup-script-prompt-visibility'
import { registerWorkspaceHttpLinkBrowserOpener } from '@/lib/browser/navigation/http-link-routing'
import { openWorkspaceHttpLink } from '@/lib/browser/workspace/open-workspace-http-link'
import { useCornerCards } from '@/lib/notifications/corner-card-turns'
import { useAppStore } from '@/store'
import AnnouncementHost from './AnnouncementHosts'

const DAY_MS = 24 * 60 * 60_000
const BREAK_MS = 4 * 60_000
const CLOSED_KEY = 'orca.announcements.closed.v1'
const OPEN_BUTTON = 'See what’s new'
const REPO: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'repo-1',
  badgeColor: '#3b82f6',
  addedAt: 0
}
const WORKTREE_ID = 'repo-1::/tmp/repo-1'

let now = Date.UTC(2030, 0, 1)

function cornerAnnouncement(id: string): RemoteAnnouncement {
  return {
    id,
    design: 'corner',
    title: 'Release update',
    action: { label: 'Read more', url: 'https://orca.dev/changelog' },
    startsAt: '2029-01-01T00:00:00Z',
    minVersion: '1.0.0'
  }
}

function advanceClock(ms: number): void {
  now += ms
  vi.setSystemTime(now)
  act(() => {
    window.dispatchEvent(new Event('focus'))
  })
}

async function flushAsync(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
}

function closedAnnouncementIds(): string[] {
  const saved: unknown = JSON.parse(window.localStorage.getItem(CLOSED_KEY) ?? '[]')
  return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : []
}

beforeEach(() => {
  now += 2 * DAY_MS
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  window.localStorage.clear()
  setSetupScriptPromptVisible(false)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  cleanup()
  setSetupScriptPromptVisible(false)
  registerWorkspaceHttpLinkBrowserOpener(openWorkspaceHttpLink)
  useAppStore.setState(useAppStore.getInitialState(), true)
  window.localStorage.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('opens corner announcement links in the system browser while Settings is active', async () => {
  const openUrl = vi.fn(() => Promise.resolve())
  const openWorkspaceBrowser = vi.fn(async () => {
    useAppStore.getState().setActiveView('terminal')
    return 'page-1'
  })
  vi.stubGlobal('api', { shell: { openUrl } })
  registerWorkspaceHttpLinkBrowserOpener(openWorkspaceBrowser)
  useAppStore.setState({
    activeView: 'settings',
    activeWorktreeId: WORKTREE_ID,
    repos: [REPO],
    settings: {
      ...getDefaultSettings('/home/test'),
      openLinksInApp: true,
      openLinksInAppInBackground: false
    }
  })

  render(createElement(AnnouncementHost, { published: [cornerAnnouncement('ann-settings')] }))
  advanceClock(BREAK_MS)

  fireEvent.click(screen.getByRole('button', { name: OPEN_BUTTON }))
  await flushAsync()

  expect(openUrl).toHaveBeenCalledExactlyOnceWith('https://orca.dev/changelog')
  expect(openWorkspaceBrowser).not.toHaveBeenCalled()
  expect(useAppStore.getState().activeView).toBe('settings')
  expect(closedAnnouncementIds()).toContain('ann-settings')
})

it('yields a corner announcement while the project setup card is visible and re-arms after', () => {
  useAppStore.setState({
    activeView: 'terminal',
    sidebarOpen: true,
    settings: getDefaultSettings('/home/test')
  })
  setSetupScriptPromptVisible(true)

  render(createElement(AnnouncementHost, { published: [cornerAnnouncement('ann-setup-yield')] }))
  advanceClock(BREAK_MS)

  expect(useCornerCards.getState().current).toBeNull()
  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).toBeNull()

  act(() => setSetupScriptPromptVisible(false))
  advanceClock(BREAK_MS)

  expect(useCornerCards.getState().current).toBe('announcement')
  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).not.toBeNull()

  act(() => setSetupScriptPromptVisible(true))
  expect(useCornerCards.getState().current).toBeNull()
  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).toBeNull()

  now += 60_000
  vi.setSystemTime(now)
  act(() => setSetupScriptPromptVisible(false))

  expect(useCornerCards.getState().current).toBe('announcement')
  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).not.toBeNull()
})

it('keeps an announcement open for retry when system browser launch fails', async () => {
  const openUrl = vi
    .fn<() => Promise<void>>()
    .mockRejectedValueOnce(new Error('no default browser'))
    .mockResolvedValueOnce(undefined)
  vi.stubGlobal('api', { shell: { openUrl } })
  useAppStore.setState({
    activeView: 'terminal',
    settings: { ...getDefaultSettings('/home/test'), openLinksInApp: false }
  })

  render(createElement(AnnouncementHost, { published: [cornerAnnouncement('ann-retry-system')] }))
  advanceClock(BREAK_MS)

  fireEvent.click(screen.getByRole('button', { name: OPEN_BUTTON }))
  await flushAsync()

  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).not.toBeNull()
  expect(closedAnnouncementIds()).not.toContain('ann-retry-system')

  fireEvent.click(screen.getByRole('button', { name: OPEN_BUTTON }))
  await flushAsync()

  expect(openUrl).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).toBeNull()
  expect(closedAnnouncementIds()).toContain('ann-retry-system')
})

it('keeps an announcement open for retry when workspace browser launch fails', async () => {
  const openWorkspaceBrowser = vi
    .fn<() => Promise<string | null>>()
    .mockRejectedValueOnce(new Error('browser launch failed'))
    .mockResolvedValueOnce('page-1')
  registerWorkspaceHttpLinkBrowserOpener(openWorkspaceBrowser)
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: WORKTREE_ID,
    repos: [REPO],
    settings: { ...getDefaultSettings('/home/test'), openLinksInApp: true }
  })

  render(createElement(AnnouncementHost, { published: [cornerAnnouncement('ann-retry-orca')] }))
  advanceClock(BREAK_MS)

  fireEvent.click(screen.getByRole('button', { name: OPEN_BUTTON }))
  await flushAsync()

  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).not.toBeNull()
  expect(closedAnnouncementIds()).not.toContain('ann-retry-orca')

  fireEvent.click(screen.getByRole('button', { name: OPEN_BUTTON }))
  await flushAsync()

  expect(openWorkspaceBrowser).toHaveBeenCalledTimes(2)
  expect(screen.queryByRole('button', { name: OPEN_BUTTON })).toBeNull()
  expect(closedAnnouncementIds()).toContain('ann-retry-orca')
})
