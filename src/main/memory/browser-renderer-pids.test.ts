import { describe, expect, it, vi } from 'vitest'
import { collectBrowserRendererPids, type WebContentsProcessInfo } from './browser-renderer-pids'

type FakeSession = { readonly name: string }

function makeWc(
  session: FakeSession,
  pid: number,
  options: { destroyed?: boolean; subframePids?: number[] } = {}
): WebContentsProcessInfo<FakeSession> {
  return {
    session,
    getOSProcessId: () => pid,
    isDestroyed: () => Boolean(options.destroyed),
    mainFrame: options.subframePids
      ? { framesInSubtree: options.subframePids.map((osProcessId) => ({ osProcessId })) }
      : null
  }
}

describe('collectBrowserRendererPids', () => {
  it('collects browser-session renderers (tabs, offscreen, popups, OOPIFs) and excludes non-browser surfaces', () => {
    const defaultSession = { name: 'default' }
    const pluginSession = { name: 'plugin' }
    const docPreviewSession = { name: 'doc-preview' }
    const browserDefaultSession = { name: 'browser-default' }
    const remoteRouteSession = { name: 'remote-route' }
    const sshRouteSession = { name: 'ssh-route' }
    const browserSessions = new Set<FakeSession>([
      browserDefaultSession,
      remoteRouteSession,
      sshRouteSession
    ])
    const isBrowserSession = vi.fn((candidate: FakeSession) => browserSessions.has(candidate))

    const pids = collectBrowserRendererPids(
      [
        makeWc(defaultSession, 100), // Orca main window
        makeWc(pluginSession, 101), // Plugin frame <webview>
        makeWc(docPreviewSession, 102), // Doc preview <webview>
        makeWc(browserDefaultSession, 200, { subframePids: [200, 201] }), // Local tab + OOPIF
        makeWc(browserDefaultSession, 202), // Offscreen serve page / extension popout
        makeWc(remoteRouteSession, 300), // Paired remote client-hosted tab
        makeWc(sshRouteSession, 400), // Direct-SSH tab
        makeWc(browserDefaultSession, 500, { destroyed: true }) // Destroyed tab
      ],
      isBrowserSession
    )

    expect(pids).toEqual(new Set([200, 201, 202, 300, 400]))
    // Each unique session is classified once per snapshot.
    expect(isBrowserSession).toHaveBeenCalledTimes(6)
  })

  it('keeps any PID shared with an Orca UI surface or its subframes out of browser PIDs', () => {
    const defaultSession = { name: 'default' }
    const browserSession = { name: 'browser' }

    const pids = collectBrowserRendererPids(
      [
        makeWc(defaultSession, 100, { subframePids: [100, 201] }),
        makeWc(browserSession, 100),
        makeWc(browserSession, 200, { subframePids: [200, 201, 202] })
      ],
      (candidate) => candidate === browserSession
    )

    expect(pids).toEqual(new Set([200, 202]))
  })

  it('ignores non-positive PIDs and WebContents that throw during teardown', () => {
    const browserSession = { name: 'browser' }
    const throwingWc: WebContentsProcessInfo<FakeSession> = {
      session: browserSession,
      getOSProcessId: () => {
        throw new Error('destroyed')
      }
    }

    const pids = collectBrowserRendererPids(
      [
        throwingWc,
        makeWc(browserSession, 0),
        makeWc(browserSession, -1),
        makeWc(browserSession, 305)
      ],
      (candidate) => candidate === browserSession
    )

    expect(pids).toEqual(new Set([305]))
  })
})
