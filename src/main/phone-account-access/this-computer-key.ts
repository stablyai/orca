import type { BotInviteCloudCall } from '../bots/team-share/bot-invite-email'
import { isComputerKeyUntold } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { OrcaCloudRequestError } from '../orca-profiles/cloud-auth/profile-cloud-request-error'

// The key phones recognize this computer by: its pairing key, once the pairing identity is loaded.
let servedKey: string | undefined

export function setThisComputerKey(publicKeyB64: string | null): void {
  servedKey = publicKeyB64 ?? undefined
}

export function thisComputerKey(): string | undefined {
  return servedKey
}

/**
 * Renews the sign-in early if the service was not told this key: after an update, or a new key. As for a
 * refused token, so within that renewal's limits. Never rejects.
 */
export async function tellComputerKey(call: BotInviteCloudCall | null): Promise<void> {
  // Before the call, which renews one that has run out.
  if (!isComputerKeyUntold(servedKey)) {
    return
  }
  try {
    await call?.(async (_token, _origin, session) => {
      if (session.computerKey !== servedKey) {
        throw new OrcaCloudRequestError(401)
      }
    })
  } catch {
    // Told at the next register or renewal.
  }
}
