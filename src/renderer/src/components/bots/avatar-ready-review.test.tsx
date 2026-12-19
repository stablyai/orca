// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ toast: vi.fn(), main: true, settings: vi.fn(), page: vi.fn() }))
vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/lib/workspace/ownership/window-ownership-client', async (original) => ({
  ...(await original<object>()),
  isMainWindow: () => mocks.main
}))
vi.mock('./bot-settings-open', () => ({
  openBotSettings: mocks.settings,
  openBotSettingsPage: mocks.page
}))

import { readyForToast } from './avatar-generation-request-apply'
import {
  BotSettingsLeaveGuardContext,
  createBotSettingsLeaveGuards,
  useBotSettingsLeaveGuard
} from './settings-view/bot-settings-leave-guard'

function Subpage({ leave }: { leave: () => Promise<boolean> }): null {
  useBotSettingsLeaveGuard(leave)
  return null
}

async function review(): Promise<void> {
  readyForToast({ hostId: 'local', id: 'b1' }, 'Scout')
  await act(async () => mocks.toast.mock.lastCall?.[1].action.onClick())
}

describe('Review on a picture that is ready', () => {
  beforeEach(() => {
    mocks.main = true
  })
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('asks an open subpage first, so an edit in conflict with the file is not dropped', async () => {
    const leave = vi.fn(async () => false)
    const guards = createBotSettingsLeaveGuards()
    const view = render(
      <BotSettingsLeaveGuardContext.Provider value={guards}>
        <Subpage leave={leave} />
      </BotSettingsLeaveGuardContext.Provider>
    )
    await review()
    expect(leave).toHaveBeenCalledTimes(1)
    expect(mocks.page).not.toHaveBeenCalled()

    leave.mockResolvedValueOnce(true)
    await review()
    expect(mocks.page).toHaveBeenCalledWith('b1')

    view.unmount()
    await review()
    expect(leave).toHaveBeenCalledTimes(2)
    expect(mocks.page).toHaveBeenCalledTimes(2)
  })

  it('stays in the window that holds the picture: only the main one shows Settings', async () => {
    await review()
    expect(mocks.page).toHaveBeenCalledTimes(1)
    expect(mocks.settings).not.toHaveBeenCalled()

    mocks.main = false
    await review()
    expect(mocks.page).toHaveBeenCalledTimes(1)
    expect(mocks.settings).toHaveBeenCalledWith('b1')
  })
})
