import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../shared/topo-profiles/account-deletion'
import type { TopoProfileAuthStatus } from '../../../shared/topo-profiles/topo-profiles'

const TRUSTED_WEB_CONTENTS_ID = 7

vi.mock('electron', () => ({
  BrowserWindow: {},
  ipcMain: {
    handle: vi.fn()
  },
  webContents: {}
}))

import { registerAppWindow, resetAppWindowRegistryForTests } from '../../window/app-window-registry'
import { registerTopoProfileAccountDeletionHandlers } from './topo-profile-account-deletion-handlers'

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
    getURL: () => 'file:///topo/index.html'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only sender and senderFrame read by isFullTrustUIRendererMainFrame.
  return {
    sender,
    senderFrame: options.missingFrame ? null : options.fromSubframe ? {} : mainFrame
  } as unknown as IpcMainInvokeEvent
}

const SIGNED_IN_AUTH_STATUS: TopoProfileAuthStatus = {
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

describe('topoProfiles account deletion IPC security boundary', () => {
  let handlers: Map<string, Handler>
  let getAuthStatus: ReturnType<typeof vi.fn<() => TopoProfileAuthStatus>>
  let accountDeletionPreview: ReturnType<typeof vi.fn<() => Promise<AccountDeletionPreviewResult>>>
  let accountDeletionStart: ReturnType<
    typeof vi.fn<(email: string, expectedUserId: string) => Promise<AccountDeletionStartResult>>
  >

  beforeEach(() => {
    resetAppWindowRegistryForTests()
    const mainWindow = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      webContents: Object.assign(new EventEmitter(), {
        id: TRUSTED_WEB_CONTENTS_ID,
        isDestroyed: () => false,
        getType: () => 'window' as const,
        getURL: () => 'file:///topo/index.html'
      })
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registry reads only lifecycle methods and webContents on the registered window.
    registerAppWindow(mainWindow as unknown as BrowserWindow, { kind: 'main', restore: 'none' })
    handlers = new Map<string, Handler>()
    getAuthStatus = vi.fn<() => TopoProfileAuthStatus>(() => SIGNED_IN_AUTH_STATUS)
    accountDeletionPreview = vi.fn<() => Promise<AccountDeletionPreviewResult>>()
    accountDeletionStart =
      vi.fn<(email: string, expectedUserId: string) => Promise<AccountDeletionStartResult>>()
    registerTopoProfileAccountDeletionHandlers(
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
    const start = handlers.get('topoProfiles:accountDeletionStart')!
    const preview = handlers.get('topoProfiles:accountDeletionPreview')!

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
    const start = handlers.get('topoProfiles:accountDeletionStart')!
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
    accountDeletionStart.mockResolvedValue({ status: 'deleting' })
    const start = handlers.get('topoProfiles:accountDeletionStart')!

    const result = await start(createSenderEvent(), {
      email: '  jane@example.com  ',
      refreshToken: 'renderer-supplied-should-be-ignored'
    })

    expect(result).toEqual({ status: 'deleting' })
    expect(accountDeletionStart).toHaveBeenCalledWith('Jane@Example.com', 'usr_1')
  })
})
