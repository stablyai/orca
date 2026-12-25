// @vitest-environment happy-dom
// Skip on the first-bot card turns bots off, so the card waits until every host has answered with
// no bot: a list still loading, a failed read or a bot whose home isn't listed must not offer it.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { mascotAvatar } from '../../../../../shared/bot-avatar'
import type { Bot } from '../../../../../shared/bot-types'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { refreshBotHost } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { SidebarBotsSection } from './SidebarBotsSection'

type ListRead = { resolve: (answer: unknown) => void; reject: (error: Error) => void }
const listReads: ListRead[] = []

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string) =>
    method === 'bots.list'
      ? new Promise((resolve, reject) => listReads.push({ resolve, reject }))
      : Promise.resolve({ groups: [] })
}))

const homeless: Bot = {
  id: 'ada',
  name: 'Ada',
  hostId: 'local',
  folder: 'ada',
  folderWorkspaceId: 'fw-ada',
  agent: 'claude',
  avatar: mascotAvatar('A1'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-ada',
  sidebarOrder: 0,
  createdAt: 1,
  updatedAt: 1
}

const decline = async (): Promise<boolean> => false

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useAppStore.setState({ settings: getDefaultSettings('/fixture') })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function renderSection(): void {
  render(
    <ConfirmationDialogContext.Provider value={decline}>
      <TooltipProvider>
        <SidebarBotsSection onOpenBot={() => {}} />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
}

function expectNoCard(): void {
  expect(screen.queryByText('Your AI teammate')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
}

it('offers no Skip while the first bot list read is pending, after it fails, or with a bot whose home is not listed', async () => {
  renderSection()
  await act(async () => {})
  expect(listReads.length).toBeGreaterThan(0)
  expectNoCard()

  await act(async () => {
    listReads.shift()!.reject(new Error('host busy'))
  })
  expectNoCard()

  const read = refreshBotHost('local')
  await act(async () => {
    while (listReads.length > 0) {
      listReads.shift()!.resolve({ bots: [homeless], threadReplies: true })
    }
    await read
  })
  expectNoCard()
})
