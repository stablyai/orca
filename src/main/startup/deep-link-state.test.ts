import { describe, expect, it } from 'vitest'
import { openBotDeepLink } from '../bots/links/bot-deep-link-open'
import {
  createDesktopHandoff,
  desktopHandoffArguments
} from '../window/activation/macos-desktop-handoff'
import { DeepLinkState } from './deep-link-state'

const UID = '29b3f43a-38a7-41d3-95ac-adac5e7bb227'
const HOST = 'q7Yk3o0c1mJwq2bqS8m1cVxQd0R4nF5tH6uI7oP8aZk'
const LINK = `orca://bot/owner-bot?botItem=219&itemUid=${UID}&host=${HOST}`

// Read only for a conversation link.
const NO_WORKSPACES = {
  getAllWorktreeMeta: () => ({}),
  getWorktreeMeta: () => undefined,
  setWorktreeMeta: () => {},
  getRepos: () => []
}

/** What the window is told to open for the link `state` holds, as it arrives over IPC. */
async function toldToOpen(state: DeepLinkState): Promise<unknown> {
  const link = state.consumeBotLink()
  return link && structuredClone(await openBotDeepLink(NO_WORKSPACES, link))
}

/** A macOS server or sidecar passes what it was opened with to a fresh desktop app's arguments. */
async function handedOver(from: DeepLinkState): Promise<DeepLinkState> {
  const args = await new Promise<readonly string[]>((handOff) =>
    createDesktopHandoff({
      canHandOff: () => true,
      drainArguments: () =>
        desktopHandoffArguments({
          deepLinks: from,
          pluginInstallLinks: { consume: () => null },
          osOpenedDocuments: { consume: () => [] }
        }),
      handOff
    })()
  )
  const desktop = new DeepLinkState()
  desktop.capture(['/Applications/Orca.app/Contents/MacOS/Orca', ...args])
  return desktop
}

// Without its pin the link opens by number, which may be another item on another computer.
describe('a link pinned to one item on one computer keeps its pin', () => {
  const opens = {
    kind: 'bot-item',
    botId: 'owner-bot',
    botItem: 219,
    pin: { itemUid: UID, host: HOST }
  }

  it('from macOS open-url', async () => {
    const state = new DeepLinkState()
    expect(state.accepts(LINK)).toBe(true)
    state.capture([LINK])
    expect(await toldToOpen(state)).toEqual(opens)
  })

  it('from the arguments of a first or second launch', async () => {
    const state = new DeepLinkState()
    state.capture(['C:\\Orca\\Orca.exe', '--allow-file-access', LINK])
    expect(await toldToOpen(state)).toEqual(opens)
  })

  it('through one macOS hand-over, or two', async () => {
    const first = new DeepLinkState()
    first.capture([LINK])
    expect(await toldToOpen(await handedOver(first))).toEqual(opens)
    const again = new DeepLinkState()
    again.capture([LINK])
    expect(await toldToOpen(await handedOver(await handedOver(again)))).toEqual(opens)
  })
})
