import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../shared/orca-profiles/account-deletion'
import type { OrcaProfileAuthStatus } from '../../../shared/orca-profiles/orca-profiles'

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

const SIGNED_IN_AUTH_STATUS: OrcaProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'prof_1',
    userId: 'usr_1',
    email: 'Jane@Example.com',
    linkedAt: 1
  }
}

describe('orcaProfiles account deletion IPC security boundary', () => {
  let handlers: Map<string, Handler>
  let getAuthStatus: ReturnType<typeof vi.fn<() => OrcaProfileAuthStatus>>
  let accountDeletionPreview: ReturnType<typeof vi.fn<() => Promise<AccountDeletionPreviewResult>>>
  let accountDeletionStart: ReturnType<
    typeof vi.fn<(email: string, expectedUserId?: string) => Promise<AccountDeletionStartResult>>
  >
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only event.sender passed to BrowserWindow.fromWebContents.
  const fakeEvent = { sender: {} } as unknown as IpcMainInvokeEvent

  beforeEach(() => {
    handlers = new Map<string, Handler>()
    getAuthStatus = vi.fn<() => OrcaProfileAuthStatus>(() => SIGNED_IN_AUTH_STATUS)
    accountDeletionPreview = vi.fn<() => Promise<AccountDeletionPreviewResult>>()
    accountDeletionStart =
      vi.fn<(email: string, expectedUserId?: string) => Promise<AccountDeletionStartResult>>()
    mockState.senderWindow = createFakeWindow()
    mockState.showMessageBox.mockReset()
    registerOrcaProfileAccountDeletionHandlers(
      { getAuthStatus, accountDeletionPreview, accountDeletionStart },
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

  it('rejects renderer-supplied email that differs from the signed-in account before showing a native dialog', async () => {
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    const result = await start(fakeEvent, { email: 'someone-else@example.com' })

    expect(result).toEqual({
      status: 'failed',
      error: 'email_mismatch',
      errorCode: 'email_mismatch'
    })
    expect(mockState.showMessageBox).not.toHaveBeenCalled()
    expect(accountDeletionStart).not.toHaveBeenCalled()
  })

  it('shows and submits the canonical signed-in email after native confirmation succeeds', async () => {
    mockState.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false })
    accountDeletionStart.mockResolvedValue({ status: 'deleting' })
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    const result = await start(fakeEvent, {
      email: '  jane@example.com  ',
      refreshToken: 'renderer-supplied-should-be-ignored'
    })

    expect(result).toEqual({ status: 'deleting' })
    expect(mockState.showMessageBox).toHaveBeenCalledWith(
      mockState.senderWindow,
      expect.objectContaining({
        message: 'Delete Orca account Jane@Example.com?'
      })
    )
    expect(accountDeletionStart).toHaveBeenCalledWith('Jane@Example.com', 'usr_1')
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
