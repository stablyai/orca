import type { DbusSessionConnection } from '../../../linux-secret-service/dbus-session-connection'
import type { LinuxCookieKeyFailure } from '../../../../shared/browser/workspaces/browser-workspace-types'

export type LinuxBrowserSecretQuery = {
  keychainService: string
  keychainAccount: string
  applications: readonly string[]
  kwalletEntry?: { service: string; folder: string }
  // XDG desktop portal app ids whose secret may key the browser's v12 values.
  portalAppIds: readonly string[]
}

export type LinuxBrowserSecrets = {
  password: Buffer | null
  portalSecrets: Buffer[]
  // Why the password, or every portal secret, could not be read.
  failure?: LinuxCookieKeyFailure
  portalFailure?: LinuxCookieKeyFailure
}

export type Lookup = {
  connection: DbusSessionConnection
  query: LinuxBrowserSecretQuery
  secrets: LinuxBrowserSecrets
  deadline: number
  // Set when an unlock prompt failed or was dismissed, so the Secret Service doesn't ask again.
  promptFailed: boolean
  // Unique bus name of the service whose unlock prompt the user dismissed.
  dismissedPromptOwner: string | null
}

export function addPortalSecret(secrets: LinuxBrowserSecrets, secret: Buffer): void {
  if (secret.length > 0 && !secrets.portalSecrets.some((known) => known.equals(secret))) {
    secrets.portalSecrets.push(secret)
  }
}
