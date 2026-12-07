// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkActionRequest } from './link-action-request'
import type { LinkDiscoveryRoute } from './link-discovery-request'

const state = vi.hoisted((): { route: LinkDiscoveryRoute | null; remembered: number } => ({
  route: null,
  remembered: 0
}))
vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ settings: {} }) } }))
vi.mock('@/lib/links/preferences/link-discovery', () => ({
  isLinkDiscoveryPending: () => true,
  canDiscoverLink: () => true
}))
vi.mock('@/lib/links/preferences/link-action-context', () => ({
  captureLinkActionContext: () => ({ linkIntent: null, groupIntent: null, clickHostId: 'local' })
}))
vi.mock('@/lib/links/preferences/link-remember-choice', () => ({
  rememberOnAdmission: () => {
    state.remembered += 1
    return () => {}
  }
}))

const { showLinkDiscovery, domLinkDiscoveryTrigger } = await import('./link-discovery-request')

const URL = 'https://example.com/'
const LOCAL: LinkDiscoveryRoute = {
  sourceOwner: { kind: 'local' },
  destinations: { primary: 'system', alternate: 'orca' }
}
const SSH: LinkDiscoveryRoute = { ...LOCAL, sourceOwner: { kind: 'ssh', connectionId: 'c1' } }
const cleanups: (() => void)[] = []

beforeEach(() => {
  state.route = LOCAL
  state.remembered = 0
})

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

function linkElement(): HTMLAnchorElement {
  const anchor = document.createElement('a')
  anchor.href = URL
  anchor.textContent = URL
  document.body.append(anchor)
  cleanups.push(() => anchor.remove())
  return anchor
}

/** Opens a chooser for the link as its owner resolves now; returns what was presented. */
function click(anchor: HTMLAnchorElement, opened: string[] = []): LinkActionRequest[] {
  const presented: LinkActionRequest[] = []
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
  anchor.dispatchEvent(event)
  showLinkDiscovery({
    url: URL,
    source: { worktreeId: 'w', route: state.route!, currentRoute: () => state.route },
    actionContext: { linkIntent: null, groupIntent: null, clickHostId: 'local' },
    event,
    trigger: domLinkDiscoveryTrigger(anchor),
    extra: {},
    restoreFocus: () => {},
    present: (request) => {
      presented.push(request)
      cleanups.push(() => request.discovery?.dispose())
    },
    close: () => {},
    open: (destination) => opened.push(destination)
  })
  return presented
}

describe('link discovery chooser ownership', () => {
  it('refocuses the open chooser on a repeat click while its owner is unchanged', () => {
    const anchor = linkElement()
    expect(click(anchor)).toHaveLength(1)
    expect(click(anchor)).toHaveLength(0)
  })

  it('replaces the open chooser when the link changed owner since it opened', () => {
    const anchor = linkElement()
    expect(click(anchor)).toHaveLength(1)
    state.route = SSH
    expect(click(anchor)).toHaveLength(1)
  })

  it('starts no Remember for a selection from a chooser whose owner went stale', () => {
    const anchor = linkElement()
    const opened: string[] = []
    const [request] = click(anchor, opened)
    vi.spyOn(request!.discovery!, 'claimSelection').mockReturnValue(true)
    state.route = SSH
    void request!.primary!.run()
    expect(state.remembered).toBe(0)
    expect(opened).toEqual([])
  })
})
