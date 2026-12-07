// @vitest-environment happy-dom
import React from 'react'
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useBotDialogLeaveGuards } from './use-bot-dialog-leave-guards'

const openSettingsTarget = vi.fn()
const openSettingsPage = vi.fn()
const closeModal = vi.fn()

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      openSettingsTarget,
      openSettingsPage,
      closeModal
    })
  }
}))

function wrapper(confirm: ConfirmationDialogContextValue): React.FC<{ children: React.ReactNode }> {
  return function Wrapper({ children }: { children: React.ReactNode }): React.JSX.Element {
    return (
      <ConfirmationDialogContext.Provider value={confirm}>
        {children}
      </ConfirmationDialogContext.Provider>
    )
  }
}

it('blocks Manage hosts and in-dialog leave actions while createInFlight is true', async () => {
  const confirm = vi.fn<ConfirmationDialogContextValue>(async () => true)
  const close = vi.fn()
  const action = vi.fn()
  const createInFlight = { current: true }
  const { result } = renderHook(
    () =>
      useBotDialogLeaveGuards({
        createInFlight,
        hasUnsavedManageHostsDraft: true,
        hasUnsavedInDialogDraft: true,
        close
      }),
    { wrapper: wrapper(confirm) }
  )

  await act(async () => {
    result.current.handleManageHosts()
    result.current.confirmIfIdle(action)
    result.current.leaveDialog(action)
  })

  expect(confirm).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
  expect(action).not.toHaveBeenCalled()
  expect(openSettingsPage).not.toHaveBeenCalled()
})

it('confirms Manage hosts independently of in-dialog transitions (e.g. reviewed share toolIds)', async () => {
  const confirm = vi.fn<ConfirmationDialogContextValue>(async () => false)
  const close = vi.fn()
  const onBack = vi.fn()
  const createInFlight = { current: false }
  const { result } = renderHook(
    () =>
      useBotDialogLeaveGuards({
        createInFlight,
        hasUnsavedManageHostsDraft: true,
        hasUnsavedInDialogDraft: false,
        close
      }),
    { wrapper: wrapper(confirm) }
  )

  await act(async () => {
    result.current.handleManageHosts()
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(close).not.toHaveBeenCalled()

  confirm.mockClear()
  await act(async () => {
    result.current.confirmIfIdle(onBack)
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(onBack).toHaveBeenCalledTimes(1)
})
