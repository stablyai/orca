import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PortForwardEntry } from '../../../../shared/remote-runtime/ssh/ssh-types'

const failures = vi.hoisted(() => ({ shown: 0 }))
vi.mock('@/lib/browser/workspace/workspace-browser-open-failure-toast', () => ({
  showBrowserOpenFailure: () => {
    failures.shown++
  }
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn() } }))

const { openForwardedUrlInSystemBrowser } = await import('./forwarded-url-system-browser-open')

// Local 3000 reaches the SSH host's port 4000.
const forward: PortForwardEntry = {
  id: 'pf-1',
  connectionId: 'target',
  localPort: 3000,
  remoteHost: 'localhost',
  remotePort: 4000
}

function stubShell(shell: Record<string, unknown>): void {
  vi.stubGlobal('window', { api: { shell } })
}

afterEach(() => {
  vi.unstubAllGlobals()
  failures.shown = 0
})

describe('forwarded system-browser opens', () => {
  it('forwards { background: true } through openForwardedUrl and the plain openUrl fallback', async () => {
    const openForwardedUrl = vi.fn(() =>
      Promise.resolve({ opened: true, url: 'http://localhost:3000/a', movedToIpv4: false })
    )
    stubShell({ openForwardedUrl })

    await openForwardedUrlInSystemBrowser('http://localhost:3000/a', forward, 'ssh', {
      background: true
    })

    expect(openForwardedUrl).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'http://localhost:3000/a', background: true })
    )

    const openUrl = vi.fn(() => Promise.resolve())
    stubShell({ openUrl })

    await openForwardedUrlInSystemBrowser('http://localhost:3000/b', forward, 'ssh', {
      background: true
    })

    expect(openUrl).toHaveBeenCalledWith('http://localhost:3000/b', { background: true })
  })
})
