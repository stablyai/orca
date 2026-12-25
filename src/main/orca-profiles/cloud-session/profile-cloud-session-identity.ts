import type { OrcaCloudSession, OrcaCloudSessionIdentity } from './profile-cloud-session-store'

/** Sessions stamped with another user's identity are never used for this profile's account. */
export function sessionBelongsToProfile(
  session: Pick<OrcaCloudSession, 'identity'>,
  cloud: { userId: string } | undefined
): boolean {
  return !session.identity || !cloud || session.identity.userId === cloud.userId
}

/** Stricter than `sessionBelongsToProfile`: one user can own several cloud profiles. */
export function sessionMatchesCloudProfile(
  { identity }: Pick<OrcaCloudSession, 'identity'>,
  cloud: OrcaCloudSessionIdentity
): boolean {
  return (
    !identity ||
    (identity.userId === cloud.userId && identity.cloudProfileId === cloud.cloudProfileId)
  )
}
