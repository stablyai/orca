// @vitest-environment happy-dom

// The stand-in a paired path mounts for a page another desktop hosts: a viewed teammate's page says it
// is on their computer, offering no server reopen; a paired server's page keeps the generic notice.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { personWorkspaceKey } from '../../../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../../../../../shared/workspace/identity/teammate-view-owner-name'
import { ClientHostedBrowserUnavailableNotice } from './client-hosted-browser-unavailable-notice'

const K = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'agent-1', accountId: 'acct-p' })

const agent: Bot = {
  id: 'agent-1',
  name: 'Atlas',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'atlas',
  folderWorkspaceId: 'home-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  shares: [
    {
      kind: 'account',
      shareId: 'share-1',
      accountId: 'acct-p',
      name: 'Priya Shah',
      email: 'priya@example.com',
      addedAt: 1
    }
  ],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'owner-home',
  createdAt: 1,
  updatedAt: 1
}

beforeEach(() => {
  // This desktop's browser host; the pages below are hosted by another one.
  vi.stubGlobal('api', { browser: { readClientHostId: () => 'owner-desktop' } })
  useAppStore.setState(useAppStore.getInitialState(), true)
  publishBots([agent])
})

afterEach(() => {
  cleanup()
  publishBots([])
  vi.unstubAllGlobals()
})

const notice = (worktreeId: string, runtimeEnvironmentId: string) =>
  render(
    <ClientHostedBrowserUnavailableNotice
      browserPageId="page-1"
      runtimeEnvironmentId={runtimeEnvironmentId}
      worktreeId={worktreeId}
      reopenUrl="https://github.com/"
      placementHostClientId="mate-laptop"
    />
  ).container.textContent

it('shows a viewed teammate’s page as open on their computer, with no server reopen', () => {
  expect(notice(K, teammateViewOwner(K))).toBe(
    'PS' +
      'Open on Priya Shah’s computer' +
      'Priya’s browser tabs show on their own computer.' +
      'https://github.com/'
  )
})

it('keeps the paired-server notice and its reopen for the owner’s own workspace', () => {
  const text = notice('folder:home-1', 'server-1')
  expect(text).toContain('This tab runs on your server')
  expect(text).toContain('Open it there to keep going.')
  expect(text).toContain('Open on server')
})

it('shows unsaved-changes notice and Reopen here action when relocation is protected', () => {
  const onReopenHere = vi.fn()
  const { container, getByRole } = render(
    <ClientHostedBrowserUnavailableNotice
      browserPageId="page-1"
      runtimeEnvironmentId="server-1"
      worktreeId="folder:home-1"
      reopenUrl="https://github.com/"
      placementHostClientId="owner-desktop"
      relocationProtected
      onReopenHere={onReopenHere}
    />
  )
  expect(container.textContent).toContain('Unsaved changes in another window')
  expect(container.textContent).not.toContain('This server has no browser.')
  fireEvent.click(getByRole('button', { name: 'Reopen here' }))
  expect(onReopenHere).toHaveBeenCalledTimes(1)
})
