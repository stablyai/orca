// @vitest-environment happy-dom
// Sharing shows only once main says this account has it: before it answers (launch, sign-in loading),
// signed out, offline or switched off, the People tab, the sharing row's teammates and the person
// filters stay hidden, whatever share list is stored; switching off live takes them away.
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { BotsSettingsPane } from '@/components/settings/bots/BotsSettingsPane'
import { LOCAL_SETTINGS_HOST_SCOPE } from '@/components/settings/host-scope/settings-host-scope'
import { useAppStore } from '@/store/index'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { offerTeamSharing } from '@/runtime/hosts/shared-bot-hosts/team-sharing-offered.test-fixture'
import {
  useCanViewTeammates,
  viewTeammateWorkspace
} from '@/runtime/teammate-view/teammate-view-owner'
import { useTeammateViewLifetime } from '@/runtime/teammate-view/teammate-view-lifetime'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { Bot } from '../../../../shared/bot-types'
import { useBotPeoplePick } from './BotPersonPickItems'
import { BotSharingGroup } from './settings-view/BotSharingPage'
import BotChatsPanel from './BotChatsPanel'

const bot: Bot = {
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
      accountId: 'acct-mate',
      name: 'Maya',
      email: 'maya@example.com',
      addedAt: 1,
      acceptedAt: 2
    }
  ],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

let stopSharing = (): void => {}
beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setActiveWorktree('folder:home-1', LOCAL_EXECUTION_HOST_ID)
  setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      call: vi.fn(async () => ({ ok: false, error: { code: 'unavailable', message: 'test' } })),
      subscribe: vi.fn(async () => ({ unsubscribe: vi.fn() }))
    }
  })
  publishBots([bot])
})

afterEach(() => {
  cleanup()
  stopSharing()
  stopSharing = () => {}
  publishBots([])
  setLocalRuntimeCapabilitiesForTests(null)
  vi.unstubAllGlobals()
})

function mountChatsAndSharingRow() {
  return render(
    <TooltipProvider>
      <BotChatsPanel />
      <BotSharingGroup bot={bot} open={() => {}} />
    </TooltipProvider>
  )
}

it('shows no sharing controls before main answers, then all of them once on, and none once switched off', async () => {
  const people = renderHook(() => ({
    canView: useCanViewTeammates(bot),
    itemsPeople: useBotPeoplePick(bot)
  }))
  mountChatsAndSharingRow()
  // At launch, before main has said anything: no controls, though the stored list names Maya. The
  // filter follows the agent's own people, so Chats opens on the viewer's own from the start.
  expect(people.result.current.canView).toBe(false)
  expect(people.result.current.itemsPeople).not.toBeNull()
  expect(screen.getByRole('button', { name: /Filter by person/ })).toBeTruthy()
  expect(screen.queryByText('Maya')).toBeNull()

  const sharing = await act(async () => offerTeamSharing())
  stopSharing = sharing.stop
  expect(people.result.current.canView).toBe(true)
  expect(people.result.current.itemsPeople).not.toBeNull()
  expect(screen.getByRole('button', { name: /Filter by person/ })).toBeTruthy()
  expect(screen.getByText('Maya')).toBeTruthy()

  act(() => sharing.publish({ hosts: [], sharing: false, requests: [] }))
  expect(people.result.current).toEqual({ canView: false, itemsPeople: null })
  expect(screen.queryByRole('button', { name: /Filter by person/ })).toBeNull()
  expect(screen.queryByText('Maya')).toBeNull()
})

it('leaves a teammate’s workspace for the owner’s own when sharing is switched off', async () => {
  const sharing = await act(async () => offerTeamSharing())
  stopSharing = sharing.stop
  renderHook(() => useTeammateViewLifetime())
  act(() => viewTeammateWorkspace(bot, 'acct-mate', 'people-row'))
  expect(useAppStore.getState().activeWorktreeId).not.toBe('folder:home-1')

  act(() => sharing.publish({ hosts: [], sharing: false, requests: [] }))
  expect(useAppStore.getState().activeWorktreeId).toBe('folder:home-1')
})

it('hides Ask before removing access in Settings › Bots until team sharing is offered', async () => {
  render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <BotsSettingsPane
          settings={{ ...getDefaultSettings('/Users/test'), botsEnabled: true }}
          updateSettings={() => {}}
          updateCleanupSettings={() => {}}
          cleanupHostScope={LOCAL_SETTINGS_HOST_SCOPE}
        />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )
  expect(screen.getByText('Ask before a new Home Chat')).toBeTruthy()
  expect(screen.queryByText('Ask before removing access')).toBeNull()

  const sharing = await act(async () => offerTeamSharing())
  stopSharing = sharing.stop
  expect(screen.getByText('Ask before removing access')).toBeTruthy()

  act(() => sharing.publish({ hosts: [], sharing: false, requests: [] }))
  expect(screen.queryByText('Ask before removing access')).toBeNull()
})
