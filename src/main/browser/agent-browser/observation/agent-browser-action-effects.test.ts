import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { runWithActionEffects, type ActionEffectsHost } from './agent-browser-action-effects'
import type { BrowserPageEvent } from '../../guest-lifecycle/page-activity/browser-page-events'
import { readBrowserActionEffects } from '../../../../shared/browser/automation/browser-action-effects'
import {
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from '../../../browser-passwords/browser-password-agent-filled-values'

vi.mock('../../routing/input-ownership/remote-cli-page-admission', () => ({
  readRemoteCliAdmittedPage: (_id: number, read: () => Promise<unknown>) => read()
}))

// Real agent-browser 0.39.4 `snapshot --delta` replies.
const UNCHANGED = { snapshot: { kind: 'unchanged', baseRevision: 1, revision: 2 } }
const FULL = {
  snapshot: { kind: 'full', revision: 1, tree: '- StaticText "client secret GOCSPX-x"' }
}

function fakeGuest(url = 'http://127.0.0.1/login.html', title = 'Login') {
  const guest = Object.assign(new EventEmitter(), {
    id: 7,
    url,
    title,
    getURL: () => guest.url,
    getTitle: () => guest.title,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    executeJavaScriptInIsolatedWorld: vi.fn(async () => true)
  })
  return guest
}

function fakeHost(
  guest: ReturnType<typeof fakeGuest>,
  snapshots: unknown[],
  hasDeltaBaseline = false
) {
  const pageEvents = new Set<(event: BrowserPageEvent) => void>()
  const tabs = new Map<string, string>([['page-1', guest.url]])
  const host: ActionEffectsHost = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the effects layer reads only the guest members faked here.
    guest: () => guest as unknown as WebContents,
    tabUrls: () => new Map(tabs),
    loadError: () => null,
    httpStatus: () => null,
    authNoticeProfile: () => ({ profileId: 'default', profileLabel: 'Default' }),
    withholdsPageText: async () => false,
    hasDeltaBaseline: () => hasDeltaBaseline,
    forgetDeltaBaseline: vi.fn(),
    snapshotDelta: vi.fn(async () => {
      const next = snapshots.shift()
      if (next instanceof Error) {
        throw next
      }
      return next
    }),
    observePageEvents: (listener) => {
      pageEvents.add(listener)
      return () => pageEvents.delete(listener)
    },
    admit: vi.fn()
  }
  return { host }
}

describe('runWithActionEffects', () => {
  it('redacts URL effects before clipping can truncate a long bearer', async () => {
    const guest = fakeGuest()
    const { host } = fakeHost(guest, [UNCHANGED, UNCHANGED])
    const result = await runWithActionEffects(host, async () => {
      guest.url = `https://kagi.com/search?token=${'synthetic'.repeat(500)}&q=one`
      guest.title = guest.url
      return { clicked: 'link' }
    })
    expect(readBrowserActionEffects(result)).toMatchObject({
      url: 'https://kagi.com/search?q=one',
      title: 'https://kagi.com/search?q=one'
    })
  })

  it('scrubs a filled password before clipping could cut it into an unmatched part', async () => {
    // Made up for this test only.
    const password = 'e2e-Rv7qx-zqpyr-5531-kite'
    rememberBrowserPasswordAgentFilledValue(password)
    try {
      const guest = fakeGuest()
      const { host } = fakeHost(guest, [UNCHANGED, UNCHANGED])
      const result = await runWithActionEffects(host, async () => {
        // The value straddles the 300-character cut of the title.
        guest.title = `${'t'.repeat(290)}${password}`
        guest.url = `http://127.0.0.1/login.html?typed=${encodeURIComponent(password)}`
        return { clicked: 'button' }
      })
      const effects = readBrowserActionEffects(result)
      expect(JSON.stringify(effects)).not.toMatch(/Rv7qx|zqpyr|5531/)
      expect(effects).toMatchObject({
        url: 'http://127.0.0.1/login.html?typed=[redacted]',
        title: `${'t'.repeat(290)}[redacted]`
      })
    } finally {
      resetBrowserPasswordAgentFilledValuesForTests()
    }
  })

  it('keeps a clipped page title from splitting a surrogate pair', async () => {
    const guest = fakeGuest()
    const { host } = fakeHost(guest, [UNCHANGED, UNCHANGED])
    // A page title at the 300-unit clip: the emoji's high surrogate would be the last unit kept.
    const result = await runWithActionEffects(host, async () => {
      guest.title = `${'a'.repeat(299)}\u{1F600}tail`
      return { clicked: 'link' }
    })
    expect(readBrowserActionEffects(result)).toMatchObject({ title: `${'a'.repeat(299)}…` })
  })

  it('returns no page text when the page became withheld while its read was under way', async () => {
    const guest = fakeGuest()
    const { host } = fakeHost(guest, [FULL], true)
    let withheld = false
    host.withholdsPageText = async () => withheld
    host.snapshotDelta = async () => {
      withheld = true
      return FULL
    }
    const result = await runWithActionEffects(host, async () => ({ clicked: 'create' }))
    expect(readBrowserActionEffects(result)?.page).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('client secret')
    expect(host.forgetDeltaBaseline).toHaveBeenCalled()
  })

  it('does not re-emit the outgoing page status or authNotice when a started navigation aborts without committing', async () => {
    const guest = fakeGuest('https://app.example.com/private', 'Not Found')
    const { host } = fakeHost(guest, [UNCHANGED], true)
    host.httpStatus = () => 404
    const result = await runWithActionEffects(host, async () => {
      guest.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      guest.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://app.example.com/download', true)
      guest.emit('did-stop-loading')
      return { clicked: 'download' }
    })
    const effects = readBrowserActionEffects(result)
    expect(effects?.httpStatus).toBeUndefined()
    expect(effects?.authNotice).toBeUndefined()
  })
})
