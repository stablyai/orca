import type { PushHostSessionStore, PushSessionLookup } from '../host-auth/host-session-store.js'
import type { ClientIpRateLimiter } from './client-ip-rate-limit.js'
import type { PushAuthAdmission } from './push-auth-admission.js'

type AdmittedSessionLookup = {
  sessions: PushHostSessionStore
  admission: PushAuthAdmission
  invalidBearerIps: ClientIpRateLimiter
}

// Admission bounds database lookups, so a cached session must not queue for it. Null means busy.
export async function lookUpAdmittedSession(
  { sessions, admission, invalidBearerIps }: AdmittedSessionLookup,
  bearer: string,
  ip: string
): Promise<PushSessionLookup | null> {
  const cached = sessions.resolveCached(bearer)
  if (cached) {
    return cached
  }
  return await admission.run(async () => {
    if (!invalidBearerIps.available(ip)) {
      return null
    }
    const result = await sessions.resolve(bearer)
    if (!result.ok) {
      invalidBearerIps.allow(ip)
    }
    return result
  })
}
