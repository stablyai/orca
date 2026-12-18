import { servePairedAndroidControl } from './paired-android-control'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { ScrcpyVideoRegistry } from '../scrcpy-video-registry'

/** An attach-scoped URL for an owner's existing scrcpy stream. ADB stays on the device host. */
export async function listenForPairedAndroidVideo(
  registry: ScrcpyVideoRegistry,
  device: string,
  relayInput?: (input: string) => void
) {
  const path = `/${randomUUID()}/stream.scrcpy`
  const server = createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== path || req.headers.origin) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' })
    res.flushHeaders()
    const unsubscribe = registry.subscribe(device, (event) => {
      if (event.type === 'end' || res.writableLength > 4 * 1024 * 1024) {
        res.destroy()
      } else if (event.type === 'frame' && !res.destroyed) {
        const { bytes, config, keyFrame } = event.frame
        const header = Buffer.allocUnsafe(5)
        header.writeUInt32BE(bytes.byteLength + 1)
        header[4] = config ? 1 : keyFrame ? 2 : 3
        res.cork()
        res.write(header)
        res.write(Buffer.from(bytes))
        res.uncork()
      }
    })
    res.once('close', unsubscribe)
  })
  const control = registry.control(device)
  if (!control && !relayInput) {
    throw new Error('The Android control stream ended.')
  }
  const closeControl = servePairedAndroidControl(
    server,
    path.replace('/stream.scrcpy', '/control.scrcpy'),
    control,
    relayInput
  )
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('The Android video listener has no TCP address.')
  }
  const { port } = address
  return {
    port,
    url: `http://127.0.0.1:${port}${path}`,
    close() {
      closeControl()
      server.close()
      server.closeAllConnections()
    }
  }
}
