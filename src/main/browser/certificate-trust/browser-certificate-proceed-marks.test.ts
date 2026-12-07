import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runWithActiveRpcCaller } from '../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  type RpcCallerIdentity
} from '../../runtime/rpc/callers/rpc-caller-identity'
import { RuntimeBrowserTabQueries } from '../../runtime/browser/tabs/browser-tab-queries'
import { browserGuestDrive } from '../guest-lifecycle/prompts/browser-external-app-guest-state'
import { BrowserCertificateTrustController } from './browser-certificate-trust-controller'

const { proceedSpy } = vi.hoisted(() => ({ proceedSpy: vi.fn(() => ({ ok: true as const })) }))

vi.mock('../sessions/requests/browser-session-request-gate', () => ({
  installBrowserSessionRequestGate: () => {},
  removeBrowserSessionRequestGate: () => {}
}))
vi.mock('../guest-lifecycle/manager/browser-manager', () => ({
  browserCertificateTrustController: { proceed: proceedSpy },
  browserManager: {}
}))

const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }
const PAGE_ID = 'page-1'

let nextId = 1500
const guests: EventEmitter[] = []
afterEach(() => {
  for (const guest of guests.splice(0)) {
    guest.emit('destroyed')
  }
  proceedSpy.mockClear()
})

/** A page whose load of a local site hit an untrusted certificate, offered to proceed. */
function heldPage(): { controller: BrowserCertificateTrustController; marksAtLoad: unknown[] } {
  const marksAtLoad: unknown[] = []
  const session = {}
  const page = Object.assign(new EventEmitter(), {
    id: nextId++,
    session,
    isDestroyed: () => false,
    loadURL: async () => {
      marksAtLoad.push(browserGuestDrive(guest))
    }
  })
  guests.push(page)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller and drive marks read only these members.
  const guest = page as unknown as Electron.WebContents
  const controller = new BrowserCertificateTrustController({
    resolveManagedGuestContext: () => ({
      browserPageId: PAGE_ID,
      worktreeId: null,
      sessionProfileId: null,
      owner: 'desktop-webview'
    }),
    resolveWebContentsIdForPage: () => guest.id,
    resolveWebContents: () => guest,
    onFailureChanged: () => {},
    createChallengeId: () => 'challenge-1'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller keys decisions by session identity only.
  controller.installSessionRequestGuard(session as unknown as Electron.Session)
  controller.handleCertificateError({
    event: { preventDefault: () => {} },
    webContents: guest,
    url: 'https://localhost:8443/',
    error: 'net::ERR_CERT_AUTHORITY_INVALID',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the identity reads only the PEM data.
    certificate: {
      data: '-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----'
    } as unknown as Electron.Certificate,
    callback: () => {},
    isMainFrame: true
  })
  return { controller, marksAtLoad }
}

describe('proceeding past a certificate warning marks the page for whoever proceeds', () => {
  it('marks the page before it loads for a paired device, but not for the desktop', () => {
    const paired = heldPage()
    expect(paired.controller.proceed(PAGE_ID, 'challenge-1', PAIRED_PERSON)).toEqual({ ok: true })
    expect(paired.marksAtLoad).toEqual([MARKED])
    const desktop = heldPage()
    // The desktop's own button passes no sender, even inside a paired device's call.
    runWithActiveRpcCaller(PAIRED_PERSON, () => desktop.controller.proceed(PAGE_ID, 'challenge-1'))
    expect(desktop.marksAtLoad).toEqual([null])
  })

  it('names the RPC caller, read as its proceed arrives, past the page lookup', async () => {
    let resolveTarget = (): void => {}
    const targets = {
      resolveBrowserCommandTarget: () =>
        new Promise((resolve) => {
          resolveTarget = () => resolve({ worktreeId: 'wt-1', browserPageId: PAGE_ID })
        })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: proceed reads only the target lookup.
    const queries = new RuntimeBrowserTabQueries({} as never, targets as never, {} as never)
    const proceeding = runWithActiveRpcCaller(PAIRED_PERSON, () =>
      queries.browserProceedCertificate({ challengeId: 'challenge-1' })
    )
    resolveTarget()
    await proceeding
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () => {
      const desktop = queries.browserProceedCertificate({ challengeId: 'challenge-1' })
      resolveTarget()
      return desktop
    })
    expect(proceedSpy.mock.calls).toEqual([
      [PAGE_ID, 'challenge-1', PAIRED_PERSON],
      [PAGE_ID, 'challenge-1', DESKTOP_RPC_CALLER]
    ])
  })
})
