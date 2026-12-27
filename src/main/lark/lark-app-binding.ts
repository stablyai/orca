import type { LarkAppCredential } from './lark-credential-store'

export function sameLarkInstallation(a: LarkAppCredential, b: LarkAppCredential): boolean {
  return (
    a.botId === b.botId &&
    a.installationId === b.installationId &&
    a.region === b.region &&
    a.ownerOpenId === b.ownerOpenId &&
    a.ownerDmBindingId === b.ownerDmBindingId
  )
}
