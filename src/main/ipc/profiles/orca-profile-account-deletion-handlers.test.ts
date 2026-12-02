import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../shared/orca-profiles/account-deletion'

const mockState = vi.hoisted(
  (): {
    senderWindow: BrowserWindow | null
    showMessageBox: ReturnType<
      typeof vi.fn<(...args: unknown[]) => Promise<{ response: number; checkboxChecked: boolean }>>
    >
  } => ({
    senderWindow: null,
    showMessageBox:
      vi.fn<(...args: unknown[]) => Promise<{ response: number; checkboxChecked: boolean }>>()
  })
)

vi.mock('electron', () => ({
  BrowserWindow: {
    fromWebContents: () => mockState.senderWindow
  },
  dialog: {
    showMessageBox: (...args: unknown[]) => mockState.showMessageBox(...args)
  },
  ipcMain: {
    handle: vi.fn()
  }
}))

import { registerOrcaProfileAccountDeletionHandlers } from './orca-profile-account-deletion-handlers'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

function createFakeWindow(options: { visible?: boolean; minimized?: boolean } = {}): BrowserWindow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the visibility checks read by confirmAccountDeletionInWindow.
  return {
    isDestroyed: () => false,
    isVisible: () => options.visible ?? true,
    isMinimized: () => options.minimized ?? false
  } as unknown as BrowserWindow
}

describe('orcaProfiles account deletion IPC security boundary', () => {
  let handlers: Map<string, Handler>
  let accountDeletionPreview: ReturnType<typeof vi.fn<() => Promise<AccountDeletionPreviewResult>>>
  let accountDeletionStart: ReturnType<
    typeof vi.fn<(email: string) => Promise<AccountDeletionStartResult>>
  >
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only event.sender passed to BrowserWindow.fromWebContents.
  const fakeEvent = { sender: {} } as unknown as IpcMainInvokeEvent

  beforeEach(() => {
    handlers = new Map<string, Handler>()
    accountDeletionPreview = vi.fn<() => Promise<AccountDeletionPreviewResult>>()
    accountDeletionStart = vi.fn<(email: string) => Promise<AccountDeletionStartResult>>()
    mockState.senderWindow = createFakeWindow()
    mockState.showMessageBox.mockReset()
    registerOrcaProfileAccountDeletionHandlers(
      { accountDeletionPreview, accountDeletionStart },
      {
        handle: (channel, handler) => {
          handlers.set(channel, handler)
        }
      }
    )
  })

  it('sends nothing when native confirmation is declined', async () => {
    mockState.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false })
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    const result = await start(fakeEvent, { email: 'jane@example.com' })

    expect(result).toEqual({ status: 'cancelled' })
    expect(mockState.showMessageBox).toHaveBeenCalledTimes(1)
    expect(accountDeletionStart).not.toHaveBeenCalled()
  })

  it('refuses to start without a visible window to confirm in', async () => {
    mockState.senderWindow = createFakeWindow({ visible: false })
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    const result = await start(fakeEvent, { email: 'jane@example.com' })

    expect(result).toEqual({ status: 'cancelled' })
    expect(mockState.showMessageBox).not.toHaveBeenCalled()
    expect(accountDeletionStart).not.toHaveBeenCalled()
  })

  it('passes only the trimmed email to main-process start after native confirmation succeeds', async () => {
    mockState.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false })
    accountDeletionStart.mockResolvedValue({ status: 'deleting' })
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    const result = await start(fakeEvent, {
      email: '  jane@example.com  ',
      refreshToken: 'renderer-supplied-should-be-ignored'
    })

    expect(result).toEqual({ status: 'deleting' })
    expect(accountDeletionStart).toHaveBeenCalledWith('jane@example.com')
  })

  it('rejects missing email before showing a native dialog', async () => {
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    const result = await start(fakeEvent, { email: '   ' })

    expect(result).toEqual({
      status: 'failed',
      error: 'email_mismatch',
      errorCode: 'email_mismatch'
    })
    expect(mockState.showMessageBox).not.toHaveBeenCalled()
    expect(accountDeletionStart).not.toHaveBeenCalled()
  })
})
