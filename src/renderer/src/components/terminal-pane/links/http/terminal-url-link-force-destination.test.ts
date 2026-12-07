import { beforeEach, describe, expect, it, vi } from 'vitest'
import '@/store/testing/app-store-test-fixture'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'
import type * as HttpLinkDestinations from '@/lib/browser/navigation/http-link-destinations'
import {
  httpLinkActionDestinationsFor,
  type HttpLinkActionDestinations
} from '@/lib/browser/navigation/http-link-destinations'
import { handleTerminalHttpLink } from './terminal-url-link-hit-testing'
import { resolveTerminalHttpLinkSourceOwner } from './terminal-http-link-source-owner'
import { terminalPaneHttpLinkDestinations } from './terminal-pane-http-link-destinations'

const { openRoutedHttpLink } = vi.hoisted(() => ({ openRoutedHttpLink: vi.fn() }))
vi.mock('@/lib/browser/navigation/http-link-destinations', async (importOriginal) => ({
  ...(await importOriginal<typeof HttpLinkDestinations>()),
  openRoutedHttpLink
}))
vi.mock('@/lib/links/preferences/link-action-context', () => ({
  captureLinkActionContext: () => ({ linkIntent: null, groupIntent: null, clickHostId: 'local' })
}))

const URL = 'https://example.com/'

function click(modifiers: Partial<MouseEvent> = {}): MouseEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial MouseEvent: routing reads only button, detail and modifier keys.
  return {
    button: 0,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    clientX: 0,
    clientY: 0,
    preventDefault: () => {},
    ...modifiers
  } as unknown as MouseEvent
}

function linkContext(
  httpPlainClickBehavior: 'actions' | 'open',
  requests: LinkActionRequest[]
): TerminalLinkActionContext {
  return {
    paneId: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pointer-gesture fake: the chooser path calls only canRequestAction.
    pointerGesture: {
      canRequestAction: () => true
    } as unknown as TerminalLinkActionContext['pointerGesture'],
    claimPtyMouse: () => true,
    claimDirectPtyMouse: () => true,
    request: (request) => requests.push(request),
    focusTerminal: () => {},
    plainClickBehavior: 'actions',
    httpPlainClickBehavior,
    rememberMode: httpPlainClickBehavior === 'actions' ? 'ask' : 'open',
    middleClickBehavior: 'actions'
  }
}

function open(
  event: MouseEvent,
  behavior: 'actions' | 'open',
  requests: LinkActionRequest[] = [],
  actionDestinations: HttpLinkActionDestinations = { primary: 'system', alternate: 'orca' }
) {
  handleTerminalHttpLink(URL, event, {
    worktreeId: 'w',
    sourceTabId: 'tab',
    sourceOwner: { kind: 'local' },
    linkActionContext: linkContext(behavior, requests),
    actionDestinations
  })
  return requests
}

beforeEach(() => {
  openRoutedHttpLink.mockReset()
})

describe('terminal URL opens force the chosen destination', () => {
  it('forces a destination on modifier clicks; Shift opens Orca only when its switch is on', () => {
    const shiftOn = { primary: 'system', alternate: 'orca', shiftOpensAlternate: true } as const
    open(click({ metaKey: true, ctrlKey: true }), 'actions')
    open(click({ metaKey: true, ctrlKey: true, shiftKey: true }), 'actions')
    open(click({ metaKey: true, ctrlKey: true, shiftKey: true }), 'actions', [], shiftOn)
    expect(openRoutedHttpLink.mock.calls.map(([, deps]) => deps.forceDestination)).toEqual([
      'system',
      'system',
      'orca'
    ])
  })

  it('forces the saved browser on a plain click in Open mode', () => {
    open(click(), 'open')
    expect(openRoutedHttpLink).toHaveBeenCalledOnce()
    expect(openRoutedHttpLink.mock.calls[0]![1].forceDestination).toBe('system')
  })

  it('forces the chosen browser from every chooser row, plain or middle click', async () => {
    const requests = [...open(click(), 'actions'), ...open(click({ button: 1 }), 'actions')]
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      await request.primary.run()
      await request.alternate!.run()
    }
    expect(openRoutedHttpLink.mock.calls.map(([, deps]) => deps.forceDestination)).toEqual([
      'system',
      'orca',
      'system',
      'orca'
    ])
  })

  it('saves nothing from a ticked middle-click chooser row', async () => {
    const [request] = open(click({ button: 1 }), 'actions')
    await request!.primary.run({ remember: true })
    expect(request!.rememberEligible).toBe(false)
    expect(openRoutedHttpLink.mock.calls[0]![1].onAdmission).toBeUndefined()
  })
})

// Printed URLs and OSC 8 links both route through handleTerminalHttpLink.
describe('a localhost link from this machine', () => {
  const LOCALHOST = 'http://localhost:5173/'
  const forced = (): unknown[] =>
    openRoutedHttpLink.mock.calls.map(([, deps]) => deps.forceDestination)

  function openLocalhost(
    event: MouseEvent,
    savedOrca: boolean,
    middleClickBehavior: 'actions' | 'open'
  ): LinkActionRequest[] {
    const requests: LinkActionRequest[] = []
    handleTerminalHttpLink(LOCALHOST, event, {
      worktreeId: 'w',
      sourceTabId: 'tab',
      sourceOwner: { kind: 'local' },
      linkActionContext: { ...linkContext('actions', requests), middleClickBehavior },
      actionDestinations: httpLinkActionDestinationsFor(
        { openLinksInApp: savedOrca },
        { kind: 'local' },
        false,
        LOCALHOST
      )
    })
    return requests
  }

  for (const savedOrca of [false, true]) {
    const saved = savedOrca ? 'orca' : 'system'

    it(`opens in Orca on a plain or Cmd click and in the system browser on Shift+Cmd (saved ${saved})`, () => {
      expect(openLocalhost(click(), savedOrca, 'actions')).toEqual([])
      openLocalhost(click({ metaKey: true, ctrlKey: true }), savedOrca, 'actions')
      openLocalhost(click({ metaKey: true, ctrlKey: true, shiftKey: true }), savedOrca, 'actions')
      expect(forced()).toEqual(['orca', 'orca', 'system'])
    })

    it(`keeps a direct middle-click on the saved browser (saved ${saved})`, () => {
      openLocalhost(click({ button: 1 }), savedOrca, 'open')
      expect(forced()).toEqual([saved])
    })

    it(`badges each middle-click chooser row with the gesture that opens it (saved ${saved})`, async () => {
      const [request] = openLocalhost(click({ button: 1 }), savedOrca, 'actions')
      // The primary row carries the Cmd badge and the alternate the Shift+Cmd badge.
      await request!.primary.run()
      await request!.alternate!.run()
      expect(forced()).toEqual(['orca', 'system'])
    })
  }
})

// "local" from an inert transport is a fallback, not evidence: restored SSH scrollback keeps asking.
describe('the localhost shortcut needs a pane known to run on this computer', () => {
  const LOCALHOST = 'http://localhost:5173/'
  function transport(ptyId: string | null) {
    return {
      getPtyId: () => ptyId,
      getRuntimeEnvironmentId: () => null,
      getConnectionId: () => null
    }
  }

  function plainClick(ptyId: string | null): LinkActionRequest[] {
    const requests: LinkActionRequest[] = []
    const pane = transport(ptyId)
    // The same per-pane call the terminal mount makes for its link callbacks.
    handleTerminalHttpLink(LOCALHOST, click(), {
      worktreeId: 'w',
      sourceTabId: 'tab',
      sourceOwner: resolveTerminalHttpLinkSourceOwner(pane),
      linkActionContext: linkContext('actions', requests),
      actionDestinations: terminalPaneHttpLinkDestinations(
        { openLinksInApp: false },
        pane,
        false,
        LOCALHOST
      )
    })
    return requests
  }

  it('asks for a link in a restored pane with no live process, and opens nothing', () => {
    expect(plainClick(null)).toHaveLength(1)
    expect(openRoutedHttpLink).not.toHaveBeenCalled()
  })

  it('opens a link from a live local pane in Orca without asking', () => {
    expect(plainClick('pty-local-1')).toEqual([])
    expect(openRoutedHttpLink.mock.calls.map(([, deps]) => deps.forceDestination)).toEqual(['orca'])
  })
})
