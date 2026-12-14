import { afterEach, describe, expect, it, vi } from 'vitest'

const { openPromptMock, guestByPageId, sessions } = vi.hoisted(() => ({
  openPromptMock: vi.fn(),
  guestByPageId: new Map<string, { id: number; isDestroyed: () => boolean; session: unknown }>(),
  sessions: new Map<string, { partition: string }>()
}))

vi.mock('electron', () => ({
  session: {
    fromPartition: (p: string) => {
      const s = sessions.get(p) ?? { partition: p }
      sessions.set(p, s)
      return s
    }
  },
  webContents: {
    fromId: (id: number) => [...guestByPageId.values()].find((g) => g.id === id) ?? null
  }
}))
vi.mock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: (pageId: string) => guestByPageId.get(pageId)?.id ?? null,
    getWebContentsIdByTabId: () => new Map([...guestByPageId.entries()].map(([p, g]) => [p, g.id])),
    resolvePagePromptTarget: () => ({
      browserPageId: 'page-1',
      renderer: { isDestroyed: () => false }
    })
  }
}))
vi.mock('../../guest-lifecycle/prompts/browser-page-prompts', () => ({
  openBrowserPagePrompt: (...args: unknown[]) => openPromptMock(...args)
}))

import * as approval from './browser-cookie-agent-approval'

const chromeWork = 'chrome\0Profile 1'
const baseReq = {
  action: 'import' as const,
  partition: 'persist:p1',
  profileId: 'default',
  browserPageId: 'page-1',
  sites: ['github.com'],
  sourceKey: chromeWork,
  sourceLabel: 'Google Chrome (Work)'
}

afterEach(() => {
  approval.resetAgentCookieApprovalsForTest()
  guestByPageId.clear()
  openPromptMock.mockReset()
})

describe('browser-cookie-agent-approval', () => {
  it('scopes approvals to (site, profile, route partition, source) and forgets them on partition clear', () => {
    const u = approval.unapprovedAgentCookieSites
    approval.approveAgentCookieSites('persist:p1', 'default', chromeWork, ['github.com'])
    expect(u('persist:p1', 'default', chromeWork, ['github.com'])).toEqual([])
    expect(u('persist:p1', 'default', 'firefox\0def', ['github.com'])).toEqual(['github.com'])
    expect(u('persist:p1', 'default', 'chrome\0Default', ['github.com'])).toEqual(['github.com'])
    expect(u('persist:p1', 'work', chromeWork, ['github.com'])).toEqual(['github.com'])
    expect(u('persist:ssh-p1', 'default', chromeWork, ['github.com'])).toEqual(['github.com'])
    expect(u('persist:p1', 'default', chromeWork, ['github.com', 'linear.app'])).toEqual([
      'linear.app'
    ])
    approval.forgetAgentCookieApprovalsForPartition('persist:p1')
    expect(u('persist:p1', 'default', chromeWork, ['github.com'])).toEqual(['github.com'])
  })

  it('prompts for unapproved sites, caches allow, never caches deny, and fails closed without a page', async () => {
    const ok = (r: typeof baseReq = baseReq) =>
      approval.requestAgentCookieApproval(r).then((x) => x.approved)
    expect(await ok({ ...baseReq, browserPageId: 'missing' })).toBe(false)
    const p1Session = { partition: 'persist:p1' }
    sessions.set('persist:p1', p1Session)
    guestByPageId.set('page-1', { id: 10, isDestroyed: () => false, session: p1Session })
    guestByPageId.set('page-other', {
      id: 11,
      isDestroyed: () => false,
      session: { partition: 'p2' }
    })
    expect(await ok({ ...baseReq, browserPageId: 'page-other' })).toBe(false)
    expect(openPromptMock).not.toHaveBeenCalled()
    openPromptMock.mockImplementationOnce((a) => {
      expect(a.details()).toEqual({
        action: 'import',
        sites: ['github.com'],
        sourceLabel: 'Google Chrome (Work)'
      })
      a.settle('deny')
      return 'prompting'
    })
    expect(await ok()).toBe(false)
    expect(
      approval.unapprovedAgentCookieSites('persist:p1', 'default', chromeWork, ['github.com'])
    ).toEqual(['github.com'])
    openPromptMock.mockImplementationOnce((a) => {
      a.settle('allow')
      return 'prompting'
    })
    expect(await ok()).toBe(true)
    expect(await ok()).toBe(true)
    expect(await ok({ ...baseReq, browserPageId: 'page-other' })).toBe(false)
    expect(openPromptMock).toHaveBeenCalledTimes(2)
    openPromptMock.mockImplementationOnce((a) => {
      approval.forgetAgentCookieApprovalsForPartition('persist:p1')
      a.settle('allow')
      return 'prompting'
    })
    expect(await ok({ ...baseReq, sites: ['github.com', 'linear.app'] })).toBe(false)
  })
})
