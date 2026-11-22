// Orca Cloud: a login whose browser leg runs on another device (the agent sign-in strip) waits as
// long as a device-auth login, since the person is switching devices to finish it.
import { DEVICE_AUTH_TIMEOUT_MS } from './codex-device-auth-prompt'

export type CodexLoginCloudOptions = {
  /** The login's browser leg runs on another device: wait as long as device auth. */
  remoteBrowser?: true
}

export function codexLoginTimeoutMs(
  options: CodexLoginCloudOptions & { deviceAuth?: unknown },
  defaultMs: number
): number {
  return options.deviceAuth || options.remoteBrowser ? DEVICE_AUTH_TIMEOUT_MS : defaultMs
}
