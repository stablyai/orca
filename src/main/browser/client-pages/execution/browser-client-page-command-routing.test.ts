import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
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

const { seenAtExecution } = vi.hoisted(() => {
  const seen: (BrowserGuestDrive | null)[] = []
  return { seenAtExecution: seen }
})

vi.mock('./browser-client-page-command-execution', () => ({
  navigateBrowserClientPageCommand: vi.fn(async () => {
    seenAtExecution.push(readDrive())
  }),
  executeBrowserClientPageAutomationCommand: vi.fn(async () => {
    seenAtExecution.push(readDrive())
  })
}))

const fakeGuest = Object.assign(new EventEmitter(), { id: 7, isDestroyed: () => false })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the drive map reads only id, isDestroyed and once.
const guest = fakeGuest as unknown as Electron.WebContents
function readDrive(): BrowserGuestDrive | null {
  return browserGuestDrive(guest)
}

function command(type: 'navigate' | 'automation'): BrowserClientHostCommandEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only the page id and command type.
  return {
    browserPageId: 'page-1',
    command:
      type === 'navigate'
        ? { type, url: 'https://chat.example.com/' }
        : { type, method: 'browser.click', params: {} }
  } as unknown as BrowserClientHostCommandEvent
}

describe('commands a paired server sends to a page this desktop hosts', () => {
  it('mark the page as driven before they navigate or automate it', async () => {
    resolveBrowserGuestDriveContentsWith((id) => (id === guest.id ? guest : null))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigate and automation routing read only these members.
    const route = {
      dependencies: { routeWebContents: {}, executeAutomation: vi.fn() },
      pages: new Map([['page-1', { registration: { webContentsId: guest.id } }]]),
      initializers: { has: () => false }
    } as unknown as BrowserClientPageCommandRoute
    const signal = new AbortController().signal

    await routeBrowserClientPageCommand(route, command('navigate'), signal)
    // The desktop user's own input releases the page; the server's next command marks it again.
    releaseBrowserGuestDrive(guest)
    expect(readDrive()).toBeNull()
    await routeBrowserClientPageCommand(route, command('automation'), signal)

    expect(seenAtExecution).toEqual([
      { agentOpened: true, cdpProxy: false },
      { agentOpened: true, cdpProxy: false }
    ])
  })
})
