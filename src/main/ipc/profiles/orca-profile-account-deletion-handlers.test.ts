import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import type {
  AccountDeletionPreviewResult,
  DesktopAccountDeletionStartResult
} from '../../../shared/orca-profiles/account-deletion'
import type { OrcaProfileAuthStatus } from '../../../shared/orca-profiles/orca-profiles'

const TRUSTED_WEB_CONTENTS_ID = 7

vi.mock('electron', () => ({
  BrowserWindow: {},
  ipcMain: {
    handle: vi.fn()
  },
  webContents: {}
}))

import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { registerOrcaProfileAccountDeletionHandlers } from './orca-profile-account-deletion-handlers'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

function createSenderEvent(
  options: {
    id?: number
    type?: ReturnType<WebContents['getType']>
    destroyed?: boolean
    fromSubframe?: boolean
    missingFrame?: boolean
  } = {}
): IpcMainInvokeEvent {
  const mainFrame = options.missingFrame ? null : {}
  const sender = {
    id: options.id ?? TRUSTED_WEB_CONTENTS_ID,
    mainFrame,
    isDestroyed: () => options.destroyed ?? false,
    getType: () => options.type ?? 'window',
    getURL: () => 'file:///orca/index.html'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only sender and senderFrame read by isFullTrustUIRendererMainFrame.
  return {
    sender,
    senderFrame: options.missingFrame ? null : options.fromSubframe ? {} : mainFrame
  } as unknown as IpcMainInvokeEvent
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
    typeof vi.fn<
      (email: string, expectedUserId: string) => Promise<DesktopAccountDeletionStartResult>
    >
  >

  beforeEach(() => {
    resetAppWindowRegistryForTests()
    const mainWindow = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), {
        id: TRUSTED_WEB_CONTENTS_ID,
        isDestroyed: () => false,
        getType: () => 'window' as const,
        getURL: () => 'file:///orca/index.html'
      })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registry reads only lifecycle methods and webContents on the registered window.
    registerAppWindow(mainWindow as unknown as BrowserWindow, { kind: 'main', restore: 'none' })
    handlers = new Map<string, Handler>()
    getAuthStatus = vi.fn<() => OrcaProfileAuthStatus>(() => SIGNED_IN_AUTH_STATUS)
    accountDeletionPreview = vi.fn<() => Promise<AccountDeletionPreviewResult>>()
    accountDeletionStart =
      vi.fn<(email: string, expectedUserId: string) => Promise<DesktopAccountDeletionStartResult>>()
    registerOrcaProfileAccountDeletionHandlers(
      { getAuthStatus, accountDeletionPreview, accountDeletionStart },
      {
        handle: (channel, handler) => {
          handlers.set(channel, handler)
        }
      }
    )
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
  })

  it('rejects untrusted senders before reading auth state or invoking account deletion', async () => {
    const start = handlers.get('orcaProfiles:accountDeletionStart')!
    const preview = handlers.get('orcaProfiles:accountDeletionPreview')!

    const untrustedEvents = [
      createSenderEvent({ id: 999 }),
      createSenderEvent({ type: 'webview' }),
      createSenderEvent({ fromSubframe: true }),
      createSenderEvent({ missingFrame: true }),
      createSenderEvent({ destroyed: true })
    ]

    for (const event of untrustedEvents) {
      await expect(start(event, { email: 'jane@example.com' })).resolves.toEqual({
        status: 'failed',
        error: 'unauthorized_sender',
        errorCode: 'unauthorized_sender'
      })
      await expect(preview(event)).resolves.toEqual({
        status: 'failed',
        error: 'unauthorized_sender'
      })
    }

    expect(getAuthStatus).not.toHaveBeenCalled()
    expect(accountDeletionPreview).not.toHaveBeenCalled()
    expect(accountDeletionStart).not.toHaveBeenCalled()
  })

  it('rejects missing or mismatched email before starting deletion', async () => {
    const start = handlers.get('orcaProfiles:accountDeletionStart')!
    const trustedEvent = createSenderEvent()

    for (const rawArgs of [{ email: '   ' }, { email: 'someone-else@example.com' }]) {
      const result = await start(trustedEvent, rawArgs)
      expect(result).toEqual({
        status: 'failed',
        error: 'email_mismatch',
        errorCode: 'email_mismatch'
      })
    }

    expect(accountDeletionStart).not.toHaveBeenCalled()
  })

  it('submits the canonical signed-in email and userId from the trusted main-frame sender', async () => {
    accountDeletionStart.mockResolvedValue({ status: 'deleting', userId: 'usr_1' })
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    const result = await start(createSenderEvent(), {
      email: '  jane@example.com  ',
      refreshToken: 'renderer-supplied-should-be-ignored'
    })

    expect(result).toEqual({ status: 'deleting', userId: 'usr_1' })
    expect(accountDeletionStart).toHaveBeenCalledWith('Jane@Example.com', 'usr_1')
  })

  it('ignores direction marks around a copied address but not inside it', async () => {
    accountDeletionStart.mockResolvedValue({ status: 'deleting', userId: 'usr_1' })
    const start = handlers.get('orcaProfiles:accountDeletionStart')!

    for (const email of [
      '\u2068someone-else@example.com\u2069',
      '\u2068jane\u200e@example.com\u2069',
      '\u2068\u2069'
    ]) {
      await expect(start(createSenderEvent(), { email })).resolves.toMatchObject({
        errorCode: 'email_mismatch'
      })
    }
    expect(accountDeletionStart).not.toHaveBeenCalled()

    await expect(
      start(createSenderEvent(), { email: ' \u2068jane@example.com\u2069 ' })
    ).resolves.toEqual({ status: 'deleting', userId: 'usr_1' })
    expect(accountDeletionStart).toHaveBeenCalledWith('Jane@Example.com', 'usr_1')
  })
})
