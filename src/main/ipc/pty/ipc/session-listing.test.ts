import { afterEach, expect, it } from 'vitest'
import { setPtyHostBindings } from '../pty-host-bindings'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../providers/pty/registry'
import { PtyWindowHolderRegistry } from '../delivery/pty-window-holder'
import { setActivePtyWindowHolderBridges } from '../delivery/pty-window-holder-bridge'
import { FakeIpcSurface, FakeWindow } from '../delivery/pty-window-holder-test-harness'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtyListedSession } from '../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import { installPtySessionListingIpcHandler } from './session-listing'

const priorProvider = getLocalPtyProvider()
afterEach(() => {
  setLocalPtyProvider(priorProvider)
  setPtyHostBindings({})
  setActivePtyWindowHolderBridges(null)
})

function setup() {
  const main = new FakeWindow()
  const secondary = new FakeWindow()
  const closed = new FakeWindow()
  const companion = new FakeWindow()
  const fullTrust = new Set([main, secondary, closed])
  const ipc = new FakeIpcSurface()
  setPtyHostBindings({
    ipc,
    resolveFullTrustWindowOfSender: (sender) =>
      [...fullTrust].find((win) => win.webContents.id === sender.id)?.asDelivery() ?? null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads only listProcesses.
  setLocalPtyProvider({
    listProcesses: async () =>
      ['unheld', 'on-secondary', 'on-closed'].map((id) => ({ id, cwd: '/', title: '' }))
  } as unknown as IPtyProvider)
  const holders = new PtyWindowHolderRegistry(main.asDelivery())
  holders.movePty('on-secondary', secondary.asDelivery(), () => {})
  holders.movePty('on-closed', closed.asDelivery(), () => {})
  closed.destroy()
  setActivePtyWindowHolderBridges({
    resolveHolderWindow: (ptyId) => holders.resolveLiveWindow(ptyId),
    movePtyToWindow: () => false,
    clearHolder: () => {},
    setDefaultWindow: () => {},
    dispose: () => {}
  })
  installPtySessionListingIpcHandler({ getLocalPtyProviderStartupPromise: () => undefined })
  const tagged = async (win: FakeWindow) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler returns PtyListedSession[].
    const sessions = (await ipc.invokeFrom(
      win.webContents,
      'pty:listSessions'
    )) as PtyListedSession[]
    return sessions.filter((session) => session.heldByOtherWindow).map((session) => session.id)
  }
  return { main, secondary, companion, tagged }
}

it('tags only sessions another live window holds, as the kill gate would refuse them', async () => {
  const { main, secondary, companion, tagged } = setup()

  // Own and dead holders stay untagged; another window's explicit hold is tagged.
  expect(await tagged(main)).toEqual(['on-secondary'])
  // Unheld PTYs fall back to main, so a secondary window cannot end them.
  expect(await tagged(secondary)).toEqual(['unheld'])
  // A non-full sender holds nothing, so its listing is unchanged.
  expect(await tagged(companion)).toEqual([])

  main.destroy()
  // With no live default, an unheld PTY has no other holder.
  expect(await tagged(secondary)).toEqual([])
})
