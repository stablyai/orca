// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { UsageLimitAutoContinueTool } from './NativeChatUsageLimitRowControls'
import type { NativeChatUsageLimitAutoContinueState } from './native-chat-usage-limit-auto-continue-setting'

const originalStore = useAppStore.getState()
const openSettingsPage = vi.fn()
const updateSettings = vi.fn(() => Promise.resolve())

function setSettingOn(on: boolean): void {
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      nativeChatAutoContinueAfterUsageLimit: on,
      automaticAccountSwitching: false
    }
  })
}

beforeEach(() => {
  useAppStore.setState({ openSettingsTarget: vi.fn(), openSettingsPage, updateSettings })
  setSettingOn(true)
})

afterEach(() => {
  cleanup()
  useAppStore.setState(originalStore, true)
  vi.clearAllMocks()
})

function clock(auto: NativeChatUsageLimitAutoContinueState): HTMLElement {
  render(
    <TooltipProvider>
      <UsageLimitAutoContinueTool auto={auto} autoTime="3:00 PM" />
    </TooltipProvider>
  )
  return screen.getByRole('button')
}

it('turns a cancelled cut back on in the chat instead of opening Settings', () => {
  const resume = vi.fn()
  const button = clock({ kind: 'cancelled', resume })

  fireEvent.click(button)

  expect(resume).toHaveBeenCalledTimes(1)
  expect(updateSettings).not.toHaveBeenCalled()
  expect(openSettingsPage).not.toHaveBeenCalled()
})

it('turns the setting on too when a cancelled cut is re-armed with the setting off', () => {
  setSettingOn(false)
  const resume = vi.fn()

  fireEvent.click(clock({ kind: 'cancelled', resume }))

  expect(updateSettings).toHaveBeenCalledWith({ nativeChatAutoContinueAfterUsageLimit: true })
  expect(resume).toHaveBeenCalledTimes(1)
  expect(openSettingsPage).not.toHaveBeenCalled()
})

it('opens Settings for a cut Orca stopped retrying, which the chat cannot turn back on', () => {
  fireEvent.click(clock({ kind: 'cancelled' }))

  expect(openSettingsPage).toHaveBeenCalledTimes(1)
})
