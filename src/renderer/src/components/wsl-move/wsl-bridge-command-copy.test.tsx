// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WslBridgeOfflineIndicator } from './WslBridgeOfflineIndicator'
import { WslBridgeRemovalNoticeCard } from './WslBridgeRemovalNotices'

const { toastError, toastSuccess } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn()
}))

vi.mock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess }
}))

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (key: string, selector?: (value: unknown) => unknown) => {
    const value = key === 'settings' ? { experimentalWslHosts: true } : true
    return selector ? selector(value) : value
  }
}))

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ openModal: vi.fn() }) }
}))

vi.mock('./wsl-sidebar-ask-order', () => ({
  useHoldWslSidebarAsk: () => {}
}))

vi.mock('./wsl-bridge-distro-registry', () => ({
  useWslBridgeDistroRegistry: (select: (state: unknown) => unknown) =>
    select({
      registry: { registered: new Set(['ubuntu']), wsl1: new Set(['ubuntu']) }
    }),
  refreshWslBridgeDistroRegistry: vi.fn(async () => {})
}))

vi.mock('@/components/wsl-move/wsl-bridge-move-distro', () => ({
  moveWslBridgeDistro: vi.fn(async () => {})
}))

const command = 'wsl --set-version Ubuntu 2'

describe('WSL bridge convert-command clipboard copy', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    Reflect.set(window, 'api', { ui: { writeClipboardText } })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'api')
    vi.clearAllMocks()
  })

  function renderRemovalNotice(): void {
    render(
      <WslBridgeRemovalNoticeCard
        notice={{ distro: 'Ubuntu', key: 'distro:ubuntu:wsl1', projects: 1, cohort: 'wsl1' }}
      />
    )
  }

  async function openOfflineMenuAndCopy(): Promise<void> {
    render(
      <WslBridgeOfflineIndicator
        distro="Ubuntu"
        why={() => 'why'}
        only={() => ({ kind: 'repo', id: 'repo-1' })}
        onRemove={() => {}}
      />
    )
    const trigger = screen.getByRole('button', { name: /Offline: opened from Windows/ })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false, pointerType: 'mouse' })
    fireEvent.click(await screen.findByRole('menuitem', { name: /Copy wsl --set-version/ }))
  }

  it('toasts a failed removal-notice copy without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))
    renderRemovalNotice()

    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }))

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
    )
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(command)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('keeps a successful removal-notice copy free of failure toasts', async () => {
    renderRemovalNotice()

    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }))

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Command copied'))
    expect(toastError).not.toHaveBeenCalled()
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(command)
  })

  it('toasts a failed offline-menu copy without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))

    await openOfflineMenuAndCopy()

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
    )
    expect(toastSuccess).not.toHaveBeenCalled()
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(command)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('keeps a successful offline-menu copy free of failure toasts', async () => {
    await openOfflineMenuAndCopy()

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('Command copied'))
    expect(toastError).not.toHaveBeenCalled()
    expect(writeClipboardText).toHaveBeenCalledExactlyOnceWith(command)
  })
})
