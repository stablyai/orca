import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  NOTCH_SET_EXPANDED_CHANNEL,
  NOTCH_SNAPSHOT_REQUEST_CHANNEL
} from '../../shared/notch/notch-snapshot'

/** Stands in for a webContents: the handlers only compare senders by identity. */
type FakeSender = { readonly name: string }

const { handlers, notchSender, appSender, setNotchExpanded, requestNotchSnapshot } = vi.hoisted(
  () => ({
    handlers: new Map<string, (event: { sender: FakeSender }, value: unknown) => void>(),
    notchSender: { name: 'notch' },
    appSender: { name: 'app' },
    setNotchExpanded: vi.fn(),
    requestNotchSnapshot: vi.fn()
  })
)

vi.mock('electron', () => ({
  ipcMain: {
    removeAllListeners: (channel: string) => handlers.delete(channel),
    on: (channel: string, handler: (event: { sender: FakeSender }, value: unknown) => void) =>
      handlers.set(channel, handler)
  }
}))
vi.mock('../notch/notch-window', () => ({
  isNotchRenderer: (sender: FakeSender) => sender === notchSender,
  requestNotchSnapshot,
  setNotchExpanded,
  setNotchInteractive: vi.fn()
}))
vi.mock('./ui', () => ({
  isFullTrustUIRenderer: (sender: FakeSender) => sender === appSender
}))
vi.mock('../window/app-window-registry', () => ({
  mainWindow: () => ({ webContents: appSender })
}))

import { registerNotchHandlers } from './notch'

function sendSetExpanded(sender: FakeSender, value: unknown): void {
  handlers.get(NOTCH_SET_EXPANDED_CHANNEL)?.({ sender }, value)
}

describe('notch setExpanded IPC', () => {
  beforeEach(() => {
    setNotchExpanded.mockClear()
    registerNotchHandlers({
      getService: () => null,
      revealPane: vi.fn(),
      onRevealRendererReady: vi.fn()
    })
  })

  it('lets the notch renderer expand and collapse', () => {
    sendSetExpanded(notchSender, true)
    sendSetExpanded(notchSender, false)
    expect(setNotchExpanded.mock.calls).toEqual([[true], [false]])
  })

  it('lets the app window only collapse the panel', () => {
    sendSetExpanded(appSender, true)
    expect(setNotchExpanded.mock.calls).toEqual([[false]])
  })

  it('ignores any other sender', () => {
    sendSetExpanded({ name: 'other' }, false)
    expect(setNotchExpanded).not.toHaveBeenCalled()
  })
})

describe('notch snapshot request IPC', () => {
  beforeEach(() => {
    requestNotchSnapshot.mockClear()
    registerNotchHandlers({
      getService: () => null,
      revealPane: vi.fn(),
      onRevealRendererReady: vi.fn()
    })
  })

  it('resends the snapshot when the notch renderer starts listening', () => {
    handlers.get(NOTCH_SNAPSHOT_REQUEST_CHANNEL)?.({ sender: notchSender }, undefined)
    expect(requestNotchSnapshot).toHaveBeenCalledTimes(1)
  })

  it('ignores requests from other senders', () => {
    handlers.get(NOTCH_SNAPSHOT_REQUEST_CHANNEL)?.({ sender: appSender }, undefined)
    expect(requestNotchSnapshot).not.toHaveBeenCalled()
  })
})
