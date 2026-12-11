import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const openExternal = vi.hoisted(() => vi.fn(async () => undefined))
const systemBrowserUrlForForward = vi.hoisted(() =>
  vi.fn(async () => ({ url: new URL('http://localhost:3000/a'), movedToIpv4: false }))
)

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
      handlers.set(channel, listener)
    }
  },
  shell: {
    openExternal
  }
}))
vi.mock('../../ports/forwarded-url-system-browser', () => ({
  systemBrowserUrlForForward
}))

import { registerForwardedUrlOpenHandler } from './forwarded-url-open-handler'

const baseRequest = {
  url: 'http://localhost:3000/a',
  forwardKind: 'ssh' as const,
  connectionId: 'ssh-1',
  forwardId: 'pf-1',
  localPort: 3000,
  remoteHost: 'localhost',
  remotePort: 3000
}

describe('shell:openForwardedUrl IPC handler', () => {
  beforeEach(() => {
    handlers.clear()
    openExternal.mockClear()
    systemBrowserUrlForForward.mockClear()
    registerForwardedUrlOpenHandler()
  })

  it('opens forwarded URLs in the foreground by default', async () => {
    const handler = handlers.get('shell:openForwardedUrl')
    const result = await handler?.({}, baseRequest)

    expect(result).toEqual({
      opened: true,
      url: 'http://localhost:3000/a',
      movedToIpv4: false
    })
    expect(openExternal).toHaveBeenCalledWith('http://localhost:3000/a')
  })

  it('passes { activate: false } when background is true', async () => {
    const handler = handlers.get('shell:openForwardedUrl')
    const result = await handler?.({}, { ...baseRequest, background: true })

    expect(result).toEqual({
      opened: true,
      url: 'http://localhost:3000/a',
      movedToIpv4: false
    })
    expect(openExternal).toHaveBeenCalledWith('http://localhost:3000/a', { activate: false })
  })

  it('rejects requests with a non-boolean background field', async () => {
    const handler = handlers.get('shell:openForwardedUrl')
    const result = await handler?.({}, { ...baseRequest, background: 'yes' })

    expect(result).toEqual({ opened: false })
    expect(systemBrowserUrlForForward).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })
})
