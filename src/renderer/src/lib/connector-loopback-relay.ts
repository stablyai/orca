// Shared desktop loopback relay for paired-host connector sign-ins (Linear, GitHub, Slack, Discord).
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { createManagedLoopback } from '@/runtime/mcp-servers/remote-oauth-loopback'
import {
  CONNECTOR_CONNECT_CODE_PATTERN,
  CONNECTOR_CONNECT_LOOPBACK_PATH
} from '../../../shared/connectors/connector-return-link-url'
import type { OauthLoopbackOutcome } from '../../../shared/oauth-loopback-ipc'

export type ConnectorLoopbackHandle = {
  readonly port: number
  readonly nonce: string
  watch: (onResult: (code: string) => Promise<OauthLoopbackOutcome>, onEnded: () => void) => void
  cancel: () => void
}

const randomNonce = (): string =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

export async function openConnectorLoopback(
  timeoutMs: number
): Promise<ConnectorLoopbackHandle | null> {
  const api = isPairedWebClientWindow() ? undefined : window.api?.oauthLoopback
  if (!api) {
    return null
  }
  const nonce = randomNonce()
  const opened = await api
    .open({
      host: '127.0.0.1',
      port: 0,
      path: CONNECTOR_CONNECT_LOOPBACK_PATH,
      mode: 'connector',
      expectedState: nonce,
      requireState: true,
      timeoutMs
    })
    .catch(() => null)
  if (!opened) {
    return null
  }
  const managed = createManagedLoopback(api, opened.listenerId)
  return {
    port: opened.port,
    nonce,
    watch: (onResult, onEnded) =>
      managed.watch(
        opened.listenerId,
        async ({ query }) => {
          const code = new URLSearchParams(query).get('r')
          return !managed.isCancelled() &&
            code !== null &&
            CONNECTOR_CONNECT_CODE_PATTERN.test(code)
            ? onResult(code)
            : { ok: false }
        },
        onEnded
      ),
    cancel: managed.cancel
  }
}
