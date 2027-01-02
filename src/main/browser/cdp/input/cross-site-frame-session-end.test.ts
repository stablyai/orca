import type { WebContents } from 'electron'
import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import {
  endWithFrameSession,
  FrameSessionEndedError,
  hasFrameCrashed
} from './cross-site-frame-session-end'
import {
  attachOrcaPageSession,
  frameSessionFor,
  isOrcaFrameSessionTraffic
} from './guest-frame-input-sessions'

// #81461: Chromium answers nothing on a crashed frame's session, which held every later input.
it('ends commands on a crashed frame, whether it crashes before or during the wait', async () => {
  const guestDebugger = new EventEmitter()
  const crashed = new Set(['crashed'])
  const reportCrash = (sessionId: string): void => {
    guestDebugger.emit('message', {}, 'Inspector.targetCrashed', {}, sessionId)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the wrapper reads only `debugger`.
  const guest = { debugger: guestDebugger } as unknown as WebContents
  const send = endWithFrameSession(guest, async (method, _params, sessionId = '') => {
    if (method === 'Inspector.enable') {
      if (crashed.has(sessionId)) {
        reportCrash(sessionId)
      }
      return {}
    }
    return await new Promise(() => {})
  })

  expect(await hasFrameCrashed(send, 'crashed')).toBe(true)
  expect(await hasFrameCrashed(send, 'busy')).toBe(false)
  await expect(send('Page.getLayoutMetrics', {}, 'crashed')).rejects.toThrow(FrameSessionEndedError)
  // Input went with its frame; a rejection would have it sent again, to the page.
  expect(await send('Input.dispatchMouseEvent', {}, 'crashed')).toEqual({})

  const probe = send('Page.getLayoutMetrics', {}, 'busy')
  const press = send('Input.dispatchMouseEvent', {}, 'busy')
  reportCrash('busy')
  await expect(probe).rejects.toThrow(FrameSessionEndedError)
  expect(await press).toEqual({})
  expect(guestDebugger.listenerCount('message')).toBe(0)
})

// A client that saw such a session would move to it, and every ref in the frame would become unknown.
it.each([
  ['frame', frameSessionFor],
  ['page', attachOrcaPageSession]
])('hides its %s session, which Chromium reports while it takes the attach', async (_, open) => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the key of the session list.
  const guest = {} as unknown as WebContents
  const targetInfo = { targetId: 'target' }
  let hidden: boolean | null = null
  const send = async (method: string): Promise<unknown> => {
    if (method === 'Target.attachToTarget') {
      const attached = { sessionId: 'orca', targetInfo }
      hidden = isOrcaFrameSessionTraffic(guest, 'Target.attachedToTarget', attached, undefined)
    }
    return { sessionId: 'orca', targetInfo }
  }
  expect(await open(guest, send, 'target')).toBe('orca')
  expect(hidden).toBe(true)
})
