import type { LarkAppCredential } from './lark-credential-store'

const PREFIX = 'owner-dm/'

export type LarkOwnerDmKey = {
  pairingId: string
  installationId: string
  ownerOpenId: string
  chatId: string
  sessionId: string
}

export function larkOwnerDmContainer(key: LarkOwnerDmKey): string {
  return PREFIX + Buffer.from(JSON.stringify(key)).toString('base64url')
}

export function readLarkOwnerDmContainer(containerId: string): LarkOwnerDmKey | null {
  if (!containerId.startsWith(PREFIX)) {
    return null
  }
  try {
    const value: unknown = JSON.parse(
      Buffer.from(containerId.slice(PREFIX.length), 'base64url').toString()
    )
    if (!value || typeof value !== 'object') {
      return null
    }
    if (
      !('pairingId' in value) ||
      typeof value.pairingId !== 'string' ||
      !value.pairingId ||
      !('installationId' in value) ||
      typeof value.installationId !== 'string' ||
      !value.installationId ||
      !('ownerOpenId' in value) ||
      typeof value.ownerOpenId !== 'string' ||
      !value.ownerOpenId ||
      !('chatId' in value) ||
      typeof value.chatId !== 'string' ||
      !value.chatId ||
      !('sessionId' in value) ||
      typeof value.sessionId !== 'string' ||
      !value.sessionId
    ) {
      return null
    }
    return {
      pairingId: value.pairingId,
      installationId: value.installationId,
      ownerOpenId: value.ownerOpenId,
      chatId: value.chatId,
      sessionId: value.sessionId
    }
  } catch {
    return null
  }
}

export function larkOwnerDmBindingMatches(
  key: LarkOwnerDmKey,
  app: LarkAppCredential | undefined
): boolean {
  return Boolean(
    app &&
    app.installationId === key.installationId &&
    app.ownerOpenId === key.ownerOpenId &&
    (app.ownerDmBindingId ?? app.installationId) === key.pairingId
  )
}
