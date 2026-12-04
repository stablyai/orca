import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import {
  browserGuestDrive,
  releaseBrowserGuestDrive,
  resolveBrowserGuestDriveContentsWith,
  type BrowserGuestDrive
} from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import {
  routeBrowserClientPageCommand,
  type BrowserClientPageCommandRoute
} from './browser-client-page-command-routing'

const fakeGuest = Object.assign(new EventEmitter(), { id: 7, isDestroyed: () => false })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drive marks read only id, isDestroyed and once.
const guest = fakeGuest as unknown as Electron.WebContents

const AUTHORITY = {
  authorityRuntimeId: 'server-runtime',
  authorityEpoch: 1,
  browserHostClientId: 'desktop',
  browserHostGeneration: 1,
  pageHostGeneration: 4
}

function command(
  command: { type: 'navigate'; url: string } | { type: 'automation'; method: string }
): BrowserClientHostCommandEvent {
  const body = command.type === 'navigate' ? command : { ...command, params: {}, agent: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the executors read only the page id, the authority and the command.
  return {
    type: 'command',
    browserPageId: 'page-1',
    ...AUTHORITY,
    command: body
  } as unknown as BrowserClientHostCommandEvent
}

describe('commands a paired server sends to a page this desktop hosts', () => {
  it('reach the page only once it is marked as driven, every time', async () => {
    resolveBrowserGuestDriveContentsWith((id) => (id === guest.id ? guest : null))
    // What the page carried at the moment each command reached its WebContents.
    const seenByPage: (BrowserGuestDrive | null)[] = []
    const page = {
      generation: AUTHORITY.pageHostGeneration,
      inventory: {
        ...AUTHORITY,
        browserProfileId: 'default',
        currentUrl: 'https://chat.example.com/'
      },
      registration: { webContentsId: guest.id, partition: 'persist:default' },
      lifecycleClaim: {},
      renderer: { rendererWebContentsId: 1, isCurrent: () => true },
      retiring: null,
      reconciling: false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigate and automation routing read only these members; the two functions stand in for the guest's WebContents and its CDP session.
    const route = {
      dependencies: {
        routeWebContents: {
          navigateGuest: async () => {
            seenByPage.push(browserGuestDrive(guest))
            return true
          }
        },
        executeAutomation: async () => {
          seenByPage.push(browserGuestDrive(guest))
          return {}
        }
      },
      pages: new Map([['page-1', page]]),
      initializers: { has: () => false }
    } as unknown as BrowserClientPageCommandRoute
    const signal = new AbortController().signal

    await routeBrowserClientPageCommand(
      route,
      command({ type: 'navigate', url: 'https://chat.example.com/next' }),
      signal
    )
    // The desktop user's own input releases the page; the server's next command marks it again.
    releaseBrowserGuestDrive(guest)
    expect(browserGuestDrive(guest)).toBeNull()
    await routeBrowserClientPageCommand(
      route,
      command({ type: 'automation', method: 'browser.click' }),
      signal
    )

    const driven = { agentOpened: true, cdpProxy: false }
    expect(seenByPage).toEqual([driven, driven])
  })
})
