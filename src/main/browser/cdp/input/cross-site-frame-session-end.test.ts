import type { WebContents } from 'electron'
import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import {
  endWithFrameSession,
  FrameSessionEndedError,
  hasFrameCrashed
} from './cross-site-frame-session-end'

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
