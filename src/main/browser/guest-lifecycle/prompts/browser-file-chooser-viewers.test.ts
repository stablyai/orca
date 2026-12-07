import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import type { BrowserFileChooserRequest } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { DESKTOP_RPC_CALLER } from '../../../runtime/rpc/callers/rpc-caller-identity'
import { browserGuestDrive, releaseBrowserGuestDrive } from './browser-external-app-guest-state'
import {
  addBrowserFileChooserViewer,
  answerBrowserFileChooser,
  askBrowserFileChooserViewer,
  browserFileChooserViewer,
  cancelHeldFileChooser
} from './browser-file-chooser-viewers'

const MARKED = { agentOpened: false, cdpProxy: true }
const HELD = { backendNodeId: 9, sessionId: undefined }

function fakeGuest(id = 41): {
  guest: WebContents
  sent: [string, unknown][]
  /** The page's mark as each command reached it. */
  marks: [string, unknown][]
} {
  const sent: [string, unknown][] = []
  const marks: [string, unknown][] = []
  const dbg = {
    isAttached: () => true,
    sendCommand: async (method: string, params: unknown) => {
      sent.push([method, params])
      marks.push([method, browserGuestDrive(guest)])
      return method === 'DOM.resolveNode' ? { object: { objectId: 'input-1' } } : {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the answer path reads only these members.
  const guest = Object.assign(new EventEmitter(), {
    id,
    debugger: dbg,
    isDestroyed: () => false,
    isCrashed: () => false,
    setIgnoreMenuShortcuts: () => {}
  }) as unknown as WebContents
  return { guest, sent, marks }
}

/** A picker the device's input opened, waiting for that device's answer. */
function heldPicker(guest: WebContents, pairedDeviceId: string): BrowserFileChooserRequest[] {
  const asked: BrowserFileChooserRequest[] = []
  addBrowserFileChooserViewer(guest.id, { pairedDeviceId, ask: (request) => asked.push(request) })
  const viewer = browserFileChooserViewer(guest.id, pairedDeviceId)!
  askBrowserFileChooserViewer(guest, viewer, { ...HELD, multiple: false })
  return asked
}

describe('streamed file chooser answers', () => {
  it('sets files only from the device whose input opened the picker', async () => {
    const { guest, sent } = fakeGuest()
    const asked: BrowserFileChooserRequest[] = []
    const remove = addBrowserFileChooserViewer(guest.id, {
      pairedDeviceId: 'device-a',
      ask: (request) => asked.push(request)
    })
    const viewer = browserFileChooserViewer(guest.id, 'device-a')
    expect(browserFileChooserViewer(guest.id, 'device-b')).toBeNull()
    askBrowserFileChooserViewer(guest, viewer!, {
      backendNodeId: 9,
      sessionId: undefined,
      multiple: true
    })
    const file = join(mkdtempSync(join(tmpdir(), 'file-chooser-')), 'a.txt')
    writeFileSync(file, 'a')
    const answer = { requestId: asked[0].requestId, files: [file] }

    expect(await answerBrowserFileChooser('device-b', answer)).toBe('rejected')
    expect(await answerBrowserFileChooser(undefined, answer)).toBe('rejected')
    expect(sent).toEqual([])
    expect(await answerBrowserFileChooser('device-a', answer)).toBe('answered')
    expect(sent).toEqual([['DOM.setFileInputFiles', { files: [file], backendNodeId: 9 }]])
    expect(await answerBrowserFileChooser('device-a', answer)).toBe('rejected')
    remove()
  })

  it('marks the page as a paired device closes its picker, as the page’s cancel handler runs', async () => {
    const { guest, marks } = fakeGuest(42)
    const paired = <T>(act: () => Promise<T>): Promise<T> =>
      runWithActiveRpcCaller({ kind: 'paired-device', deviceId: 'device-a' }, act)
    const closed = { requestId: heldPicker(guest, 'device-a')[0].requestId, files: null }
    await expect(paired(() => answerBrowserFileChooser('device-a', closed))).resolves.toBe(
      'answered'
    )
    expect(marks).toEqual([
      ['DOM.resolveNode', null],
      ['Runtime.callFunctionOn', MARKED]
    ])
    // A staged file that is missing cancels the picker too, once the desktop user freed the page.
    releaseBrowserGuestDrive(guest)
    const missing = {
      requestId: heldPicker(guest, 'device-a')[0].requestId,
      files: [join(tmpdir(), 'missing-staged-file.txt')]
    }
    await expect(paired(() => answerBrowserFileChooser('device-a', missing))).rejects.toThrow()
    expect(marks.slice(2)).toEqual([
      ['DOM.resolveNode', null],
      ['Runtime.callFunctionOn', MARKED]
    ])
    guest.emit('destroyed')
  })

  it('leaves the page unmarked when the desktop or a teardown closes a held picker', async () => {
    const { guest, marks } = fakeGuest(43)
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () => cancelHeldFileChooser(guest, HELD))
    // The device's newer picker replaces its older one, outside any call.
    heldPicker(guest, 'device-a')
    heldPicker(guest, 'device-a')
    await expect.poll(() => marks.length).toBe(4)
    expect(marks.map(([, mark]) => mark)).toEqual([null, null, null, null])
    guest.emit('destroyed')
  })
})
