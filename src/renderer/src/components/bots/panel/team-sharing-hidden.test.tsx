// @vitest-environment happy-dom
// Sharing shows only once main says this account has it: before it answers (launch, sign-in loading),
// signed out, offline or switched off, the People tab, the sharing row's teammates and the person
// filters stay hidden, whatever share list is stored; switching off live takes them away.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { BotsSettingsPane } from '@/components/settings/bots/BotsSettingsPane'
import { LinkedAccountsSettings } from '@/components/settings/accounts/orca/LinkedAccountsSettings'
import { PairedServerAgentAccessSection } from '@/components/settings/bots/PairedServerAgentAccessSwitch'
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
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { BotSharedFromSchema } from '../../../../../shared/bots/sharing/bot-shared-from'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotPeoplePick } from '../access/BotPersonPickItems'
import { BotPanelHeader } from './BotPanelHeader'
import { BotSidebarOptionsMenu } from '../sidebar/BotSidebarOptionsMenu'
import { BotSharedFromLine } from '../settings-view/BotSharedFromLine'
import { BotSharingGroup, BotSharingPage } from '../settings-view/BotSharingPage'
import { useBotPictureSetting } from '../../settings/bots/use-bot-picture-setting'
import BotChatsPanel from '../BotChatsPanel'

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
  // At launch, before main has said anything: fail closed on every sharing surface, though the
  // stored share list names Maya.
  expect(people.result.current.canView).toBe(false)
  expect(people.result.current.itemsPeople).toBeNull()
  expect(screen.queryByRole('button', { name: /Filter by person/ })).toBeNull()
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
  expect(screen.getByText('Enable bots')).toBeTruthy()
  expect(screen.queryByText('Ask before a new Home Chat')).toBeNull()
  expect(screen.queryByText('Ask before removing access')).toBeNull()

  const sharing = await act(async () => offerTeamSharing())
  stopSharing = sharing.stop
  expect(screen.getByText('Ask before removing access')).toBeTruthy()

  act(() => sharing.publish({ hosts: [], sharing: false, requests: [] }))
  expect(screen.queryByText('Ask before removing access')).toBeNull()
})

it('shows main copy-link UI, hides Hide shared agents, makes zero Linked accounts calls when off, and shows all when allow-listed', async () => {
  const copiedBot: Bot = {
    ...bot,
    sharedFrom: BotSharedFromSchema.parse({
      shareId: 'link-1',
      packageId: 'pkg-1',
      versionId: 'v-1',
      sharedBy: 'Maya',
      sharedAt: '2026-11-08T00:00:00Z'
    })
  }
  useAppStore.setState({
    botSidebarView: { ...useAppStore.getState().botSidebarView, hideSharedBots: true }
  })
  const rpcCalls: string[] = []
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      call: vi.fn(async ({ method }: { method: string }) => {
        rpcCalls.push(method)
        if (method === 'bots.share.status') {
          return { ok: true, result: { status: 'ok', value: [] } }
        }
        if (method === 'bots.links.list') {
          return { ok: true, result: { ok: true, value: { links: [] } } }
        }
        return { ok: false, error: { code: 'unavailable', message: 'test' } }
      }),
      subscribe: vi.fn(async () => ({ unsubscribe: vi.fn() }))
    }
  })

  function HeaderWithRealPicture({ target }: { target: Bot }) {
    const picture = useBotPictureSetting(target, async () => null)
    return <BotPanelHeader bot={target} now={{ needsYou: 0, working: 0 }} picture={picture} />
  }

  render(
    <TooltipProvider>
      <ConfirmationDialogProvider>
        <BotSharingPage bot={copiedBot} />
        <BotSharedFromLine bot={copiedBot} />
        <BotSidebarOptionsMenu entries={[]} />
        <LinkedAccountsSettings hostId={LOCAL_EXECUTION_HOST_ID} hostName={null} />
        <HeaderWithRealPicture target={copiedBot} />
      </ConfirmationDialogProvider>
    </TooltipProvider>
  )

  // Gate unknown (null) before main answers: fail closed, main-branch copy and behavior.
  expect(screen.getByText('Shared by Maya')).toBeTruthy()
  expect(screen.queryByText('Copied from Maya')).toBeNull()
  expect(screen.getByRole('button', { name: 'Share bot…' })).toBeTruthy()
  expect(screen.queryByText('Teammates')).toBeNull()
  expect(screen.queryByText('Create copy link')).toBeNull()
  // Persisted hideSharedBots does not count toward active filters when sharing is off.
  expect(screen.getByRole('button', { name: 'Bot options' })).toBeTruthy()
  expect(rpcCalls).not.toContain('bots.links.list')

  fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), { button: 0, ctrlKey: false })
  expect(await screen.findByRole('menuitem', { name: 'Share bot…' })).toBeTruthy()
  expect(screen.queryByRole('menuitem', { name: 'Share with teammates…' })).toBeNull()
  expect(screen.queryByRole('menuitem', { name: 'Send a copy…' })).toBeNull()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

  // Turn gate ON (allow-listed account): team sharing surfaces appear.
  const sharing = await act(async () => offerTeamSharing())
  stopSharing = sharing.stop
  expect(screen.getByText('Copied from Maya')).toBeTruthy()
  expect(screen.getByText('Teammates')).toBeTruthy()
  expect(await screen.findByText('Create copy link')).toBeTruthy()
  expect(screen.getByRole('button', { name: /Bot options \(1 filter/ })).toBeTruthy()
  expect(rpcCalls).toContain('bots.links.list')
  fireEvent.pointerDown(screen.getByRole('button', { name: 'More' }), { button: 0, ctrlKey: false })
  expect(await screen.findByRole('menuitem', { name: 'Share with teammates…' })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: 'Send a copy…' })).toBeTruthy()
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

  // Turn gate OFF again: everything reverts cleanly to main-branch UI.
  act(() => sharing.publish({ hosts: [], sharing: false, requests: [] }))
  expect(screen.getByText('Shared by Maya')).toBeTruthy()
  expect(screen.queryByText('Teammates')).toBeNull()
  expect(screen.queryByText('Create copy link')).toBeNull()
  expect(screen.getByRole('button', { name: 'Bot options' })).toBeTruthy()
})

it('keeps server-to-client messaging switches visible whether team sharing is off or on', async () => {
  const onChange = vi.fn()
  const servers = [
    {
      environmentId: 'env-server-1',
      serverName: 'Studio Mac',
      serverKey: 'key-1',
      platform: 'darwin' as const,
      access: 'allowed' as const,
      supported: true
    }
  ]
  render(
    <TooltipProvider>
      <PairedServerAgentAccessSection servers={servers} onChange={onChange} />
    </TooltipProvider>
  )
  // Gate unknown / off: server-to-client messaging switch stays visible and interactive.
  expect(screen.getByText('Messages from other computers')).toBeTruthy()
  expect(
    screen.getByRole('switch', { name: 'Always allow agents on Studio Mac to message bots here' })
  ).toBeTruthy()

  // Gate on: still visible.
  const sharing = await act(async () => offerTeamSharing())
  stopSharing = sharing.stop
  expect(
    screen.getByRole('switch', { name: 'Always allow agents on Studio Mac to message bots here' })
  ).toBeTruthy()

  // Gate off: still visible.
  act(() => sharing.publish({ hosts: [], sharing: false, requests: [] }))
  expect(
    screen.getByRole('switch', { name: 'Always allow agents on Studio Mac to message bots here' })
  ).toBeTruthy()
})
