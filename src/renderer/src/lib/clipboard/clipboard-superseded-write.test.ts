// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SupersededClipboardWriteError } from '../../../../shared/clipboard/clipboard-text'

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

import { beginWebClipboardWrite } from '@/lib/clipboard/clipboard-copy-order'
import { isSupersededClipboardWriteError } from '@/lib/clipboard/clipboard-write-failure'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { copySignInLink } from '@/components/settings/accounts/sign-in/copy-sign-in-link'
import { copyMobileRelayDiagnostics } from '@/components/settings/mobile/mobile-relay-diagnostics'
import { getWorktreeCardTaskActions } from '@/components/sidebar/workspace-card/review/worktree-card-task-actions'

const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

beforeEach(() => {
  writeClipboardText.mockReset()
  toast.error.mockReset()
  toast.success.mockReset()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ui: { writeClipboardText } }
  })
})

afterEach(cleanup)

async function realSupersededError(): Promise<Error> {
  let finishFirst: () => void = () => {}
  const firstValidation = new Promise<void>((resolve) => {
    finishFirst = resolve
  })
  const first = beginWebClipboardWrite(firstValidation)
  const second = beginWebClipboardWrite(Promise.resolve())
  const assertSecond = await second
  assertSecond()
  finishFirst()
  const assertFirst = await first
  let thrown: unknown
  try {
    assertFirst()
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(SupersededClipboardWriteError)
  return thrown instanceof Error ? thrown : new Error('expected a thrown error')
}

it('produces a SupersededClipboardWriteError when a newer web copy validates first', async () => {
  const error = await realSupersededError()
  expect(error).toBeInstanceOf(SupersededClipboardWriteError)
  expect(isSupersededClipboardWriteError(error)).toBe(true)
  expect(isSupersededClipboardWriteError(new Error('denied'))).toBe(false)
})

it('keeps the copy-sign-in-link failure quiet when a newer copy superseded it', async () => {
  writeClipboardText.mockRejectedValueOnce(await realSupersededError())
  expect(await copySignInLink('https://example.test/sign-in')).toBe(false)
  expect(toast.error).not.toHaveBeenCalled()

  writeClipboardText.mockRejectedValueOnce(new Error('denied'))
  expect(await copySignInLink('https://example.test/sign-in')).toBe(false)
  expect(toast.error).toHaveBeenCalledTimes(1)
})

it('keeps the relay diagnostics failure quiet when a newer copy superseded it', async () => {
  const args = {
    connectionMode: 'automatic' as const,
    failure: { code: 'denied', stage: 'provider_missing' as const, message: 'denied' },
    selectedAddress: undefined,
    isMounted: () => true
  }
  writeClipboardText.mockRejectedValueOnce(await realSupersededError())
  expect(await copyMobileRelayDiagnostics(args)).toBe(false)
  expect(toast.error).not.toHaveBeenCalled()

  writeClipboardText.mockRejectedValueOnce(new Error('denied'))
  expect(await copyMobileRelayDiagnostics(args)).toBe(false)
  expect(toast.error).toHaveBeenCalledTimes(1)
})

it('keeps the worktree card link copy quiet when a newer copy superseded it', async () => {
  writeClipboardText.mockRejectedValueOnce(await realSupersededError())
  const actions = getWorktreeCardTaskActions(() => {}, {})
  actions.onCopyLink('https://github.com/acme/widgets/issues/1')
  await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledTimes(1))
  await Promise.resolve()
  expect(toast.error).not.toHaveBeenCalled()
  expect(toast.success).not.toHaveBeenCalled()
})

it('stays idle instead of failed in the clipboard feedback hook when superseded', async () => {
  const onCopyError = vi.fn()
  const page = renderHook(() =>
    useClipboardTextCopyFeedback('text', {
      writeText: async () => {
        throw new SupersededClipboardWriteError('Clipboard write superseded')
      },
      onCopyError
    })
  )
  let copied = true
  await act(async () => {
    copied = await page.result.current.copyText()
  })
  expect(copied).toBe(false)
  expect(page.result.current.status).toBe('idle')
  expect(onCopyError).not.toHaveBeenCalled()

  page.rerender()
  const failing = renderHook(() =>
    useClipboardTextCopyFeedback('text', {
      writeText: async () => {
        throw new Error('denied')
      },
      onCopyError
    })
  )
  await act(async () => {
    copied = await failing.result.current.copyText()
  })
  expect(copied).toBe(false)
  expect(failing.result.current.status).toBe('failed')
  expect(onCopyError).toHaveBeenCalledTimes(1)
})
