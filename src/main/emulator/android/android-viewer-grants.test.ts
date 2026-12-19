import { expect, it } from 'vitest'
import { AndroidViewerGrants } from './android-viewer-grants'
import { sendScrcpyHidKey, sendScrcpyKey, sendScrcpyText } from './scrcpy-input-queue'

it('keeps a desktop upload live until the last workspace video closes', () => {
  const grants = new AndroidViewerGrants()
  const watch = (key: string) => {
    const path = grants.issue({
      key,
      peer: 'desktop',
      allowed: () => true,
      observe: () => () => {}
    })
    return grants.watch(path, true, () => {})
  }
  const first = watch('one')
  const second = watch('two')
  const upload = grants.active('desktop')
  first?.()
  expect(upload?.aborted).toBe(false)
  expect(grants.active('desktop')).toBe(upload)
  second?.()
  expect(upload?.aborted).toBe(true)
  grants.close()
})

it('drops revoked clipboard and key input without dropping another viewer’s text', async () => {
  const frames: Buffer[] = []
  const control = {
    uhidKeyboard: true,
    videoSize: () => null,
    sendControl: (frame: Buffer) => {
      frames.push(frame)
      return true
    }
  }
  const viewer = new AbortController()
  const canceled = sendScrcpyText(control, 'é', { signal: viewer.signal })
  const key = sendScrcpyKey(control, 'enter', { signal: viewer.signal })
  const hid = sendScrcpyHidKey(
    control,
    { usage: 4, shift: false },
    async () => false,
    viewer.signal
  )
  const kept = sendScrcpyText(control, 'q')
  viewer.abort()
  expect(await Promise.all([canceled, key, hid, kept])).toEqual([false, false, false, true])
  expect(frames.map((frame) => frame.toString('hex'))).toEqual(['010000000171'])
})
