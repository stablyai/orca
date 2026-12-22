import { expect, it } from 'vitest'
import { listenForBrowserPinchZoom, withoutBrowserPinchZoom } from './browser-pinch-zoom'

it('captures a zoomed page only once 1x is drawn, and keeps pinch off until it is done', async () => {
  const log: string[] = []
  let draw = (): void => {}
  const sender = {
    isDestroyed: () => false,
    send: (_channel: string, command: string) => log.push(command),
    hostWebContents: { executeJavaScript: () => new Promise<void>((resolve) => (draw = resolve)) }
  }
  let report = (_zoomed: boolean): void => {}
  listenForBrowserPinchZoom({
    on: (_channel, listener) => (report = (zoomed) => listener({ sender }, zoomed))
  })
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve))

  report(true)
  // The page is back at 1x, but the window still shows the zoomed frame.
  report(false)
  const captured = withoutBrowserPinchZoom(sender, async () => {
    log.push('capture')
    report(true)
  })
  await settle()
  expect(log).toEqual(['hold'])

  draw()
  await captured
  expect(log).toEqual(['hold', 'capture', 'hold', 'release'])
})
