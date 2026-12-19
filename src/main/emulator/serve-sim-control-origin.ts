import type { Session } from 'electron'

// A helper's control socket, local or through a runtime port forward: ws://127.0.0.1:<port>/helper/<udid>/ws.
const HELPER_CONTROL_SOCKET = /^ws:\/\/127\.0\.0\.1:\d+\/helper\/[^/?#]+\/ws$/

const PAIRED_DEVICE_CONTROL_SOCKET =
  /^ws:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}\/control\.(?:scrcpy|simulator)$/

function isOrcaPageOrigin(origin: string, devRendererUrl: string | undefined): boolean {
  if (origin === 'file://') {
    return true
  }
  try {
    return devRendererUrl !== undefined && new URL(devRendererUrl).origin === origin
  } catch {
    return false
  }
}

/** serve-sim 0.1.49+ refuses cross-origin WebSocket upgrades, and Orca's page origin (file:// or the
 *  dev server) is never the helper's. Its loopback check still applies to the socket, as for main's. */
export function installServeSimControlOriginPolicy(
  target: Session,
  devRendererUrl: string | undefined
): void {
  target.webRequest.onBeforeSendHeaders(
    { urls: ['ws://127.0.0.1/*'], types: ['webSocket'] },
    (details, callback) => {
      const headers = details.requestHeaders
      const originKey = Object.keys(headers).find((name) => name.toLowerCase() === 'origin')
      if (
        !originKey ||
        (!HELPER_CONTROL_SOCKET.test(details.url) &&
          !PAIRED_DEVICE_CONTROL_SOCKET.test(details.url)) ||
        !isOrcaPageOrigin(headers[originKey], devRendererUrl)
      ) {
        callback({})
        return
      }
      const { [originKey]: _origin, ...withoutOrigin } = headers
      callback({ requestHeaders: withoutOrigin })
    }
  )
}
