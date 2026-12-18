import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TOPO_CLOUD_TEAM_POLICY_FLAGS,
  TOPO_CLOUD_TEAM_SETTINGS
} from '../../shared/topo-profiles/topo-cloud-team-policy'
import { assertAgentBrowserPassthroughStaysOnPage } from './agent-browser/protocol/agent-browser-passthrough-arguments'
import {
  assertTeamAllowsBrowserRpc,
  isTeamBrowserAgentCookieAccessBlocked,
  isTeamBrowserCookieImportBlocked,
  isTeamBrowserPasswordImportBlocked
} from './browser-team-policy'

let activeFlags: Record<string, boolean> = {}

vi.mock('../topo-profiles/cloud-auth/active-team-capabilities', () => ({
  isTeamFeatureBlocked: (flag: string) =>
    activeFlags[TOPO_CLOUD_TEAM_SETTINGS] === true && activeFlags[flag] === false
}))

const AGENT_CALLER = { kind: 'local-cli' as const }
const HUMAN_CALLER = { kind: 'desktop' as const }

afterEach(() => {
  activeFlags = {}
})

describe('browser team policy controls', () => {
  it('defaults to allowed when team policy flags are absent or true', () => {
    expect(isTeamBrowserCookieImportBlocked()).toBe(false)
    expect(isTeamBrowserPasswordImportBlocked()).toBe(false)
    expect(isTeamBrowserAgentCookieAccessBlocked()).toBe(false)
    expect(() => assertTeamAllowsBrowserRpc('browser.cookie.get', AGENT_CALLER)).not.toThrow()
    expect(() =>
      assertTeamAllowsBrowserRpc('browser.profileImportFromBrowser', HUMAN_CALLER)
    ).not.toThrow()
  })

  it('blocks cookie import RPC when browser.cookieImport is false', () => {
    activeFlags = {
      [TOPO_CLOUD_TEAM_SETTINGS]: true,
      [TOPO_CLOUD_TEAM_POLICY_FLAGS.browserCookieImport]: false
    }
    expect(isTeamBrowserCookieImportBlocked()).toBe(true)
    for (const method of [
      'browser.profileImportFromBrowser',
      'browser.profileImportSitesFromBrowser',
      'browser.profileListSourceSites',
      'browser.profileCookieRefreshSource',
      'browser.profileRefreshCookies'
    ]) {
      expect(() => assertTeamAllowsBrowserRpc(method, HUMAN_CALLER)).toThrow(
        /Cookie import is turned off by your team/
      )
    }
    expect(() => assertTeamAllowsBrowserRpc('browser.profileList', HUMAN_CALLER)).not.toThrow()
  })

  it('blocks password import flag when browser.passwordImport is false', () => {
    activeFlags = {
      [TOPO_CLOUD_TEAM_SETTINGS]: true,
      [TOPO_CLOUD_TEAM_POLICY_FLAGS.browserPasswordImport]: false
    }
    expect(isTeamBrowserPasswordImportBlocked()).toBe(true)
  })

  it('blocks agent cookie RPCs and passthrough cookies commands when browser.agentCookieAccess is false', () => {
    activeFlags = {
      [TOPO_CLOUD_TEAM_SETTINGS]: true,
      [TOPO_CLOUD_TEAM_POLICY_FLAGS.browserAgentCookieAccess]: false
    }
    expect(isTeamBrowserAgentCookieAccessBlocked()).toBe(true)

    for (const method of ['browser.cookie.get', 'browser.cookie.set', 'browser.cookie.delete']) {
      expect(() => assertTeamAllowsBrowserRpc(method, AGENT_CALLER)).toThrow(
        /Agent cookie access is turned off by your team/
      )
      expect(() => assertTeamAllowsBrowserRpc(method, HUMAN_CALLER)).not.toThrow()
    }
    // Non-cookie browser RPCs stay allowed when only agentCookieAccess is blocked.
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).not.toThrow()

    // Raw browser.exec passthrough must also refuse cookies and batched cookies commands.
    expect(() =>
      assertAgentBrowserPassthroughStaysOnPage(['cookies', 'get'], { blockCookies: true })
    ).toThrow(/Agent cookie access is turned off by your team/)
    expect(() =>
      assertAgentBrowserPassthroughStaysOnPage(['batch', 'cookies get'], { blockCookies: true })
    ).toThrow(/Agent cookie access is turned off by your team/)
    expect(() =>
      assertAgentBrowserPassthroughStaysOnPage(['cookies', 'get'], { blockCookies: false })
    ).not.toThrow()
  })
})
