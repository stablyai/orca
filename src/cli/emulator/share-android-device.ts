import type { PairedRuntimeConnection } from '../../shared/remote-runtime/pairing/paired-runtime-connection'
import WebSocket from 'ws'
import { RuntimeClient } from '../runtime/client'
import { resolveRemoteConnection } from '../runtime/pairing/runtime-remote-pairing'
import { subscribeRemoteRuntimeTransport } from '../../shared/remote-runtime/requests/remote-runtime-subscription-transport'

export async function shareAndroidDevice(
  profile: string,
  hub: string,
  device: string,
  name: string
) {
  const connection = await resolveRemoteConnection(profile, null, hub)
  if (!connection) {
    throw new Error('Choose a paired hub.')
  }
  const local = new RuntimeClient(profile, undefined, null, null)
  const {
    result: { streamUrl }
  } = await local.call<{ streamUrl: string }>('emulator.androidShareSource', { device })
  return shareAndroidVideoSource(connection, streamUrl, name)
}

export async function shareAndroidVideoSource(
  connection: PairedRuntimeConnection,
  streamUrl: string,
  name: string
) {
  const url = new URL(streamUrl)
  if (
    url.hostname !== '127.0.0.1' ||
    url.protocol !== 'http:' ||
    !url.pathname.endsWith('/stream.scrcpy')
  ) {
    throw new Error('Invalid local video source.')
  }
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  const control = new WebSocket(
    streamUrl.replace(/^http:/, 'ws:').replace('/stream.scrcpy', '/control.scrcpy')
  )
  control.on('error', cancel)
  control.on('close', cancel)
  let subscription: Awaited<ReturnType<typeof subscribeRemoteRuntimeTransport>> | undefined
  try {
    subscription = await subscribeRemoteRuntimeTransport(
      connection,
      'emulator.shareAndroid',
      { name },
      15000,
      {
        onResponse: (response) => {
          if (!response.ok) {
            cancel()
          }
        },
        onBinary: (bytes) => {
          if (control.readyState === WebSocket.OPEN) {
            control.send(Buffer.from(bytes).toString())
          }
        },
        onClose: cancel,
        onError: cancel
      },
      { signal: stop.signal }
    )
    const response = await fetch(streamUrl, { signal: stop.signal, redirect: 'error' })
    if (!response.ok || !response.body) {
      throw new Error('The device stream is unavailable.')
    }
    console.log('Sharing with authorized desktops on the selected hub. Press Ctrl+C to stop.')
    for await (const chunk of response.body) {
      if (!subscription.sendBinary(chunk)) {
        throw new Error('Device sharing connection closed.')
      }
    }
  } catch (error) {
    if (!stop.signal.aborted) {
      throw error
    }
  } finally {
    cancel()
    subscription?.close()
    control.terminate()
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}
