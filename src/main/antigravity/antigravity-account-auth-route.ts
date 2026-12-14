import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { AntigravityChatAuthConfig } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'

const routeSchema = lazyZodSchema(() =>
  z.strictObject({
    email: z.email().trim().toLowerCase(),
    project: z.string().trim().min(1),
    location: z.enum(['global', 'us', 'eu'])
  })
)

type AuthRoute = z.infer<typeof routeSchema>

export async function readAntigravityAccountAuthRoute(
  userDataPath: string
): Promise<AuthRoute | null> {
  const path = join(userDataPath, 'antigravity-account-auth-route.json')
  const raw = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  })
  return raw === null ? null : routeSchema.parse(JSON.parse(raw))
}

export function antigravityAuthForSelectedAccount(
  route: AuthRoute,
  selectedEmail: string | null | undefined,
  current: AntigravityChatAuthConfig | undefined
): AntigravityChatAuthConfig | undefined {
  if (!selectedEmail) {
    return undefined
  }
  if (selectedEmail.trim().toLowerCase() === route.email) {
    return { method: 'agent-platform', gcpProject: route.project, gcpLocation: route.location }
  }
  if (
    current?.method === 'agent-platform' &&
    current.gcpProject === route.project &&
    (current.gcpLocation || 'global') === route.location
  ) {
    return { method: 'oauth-personal' }
  }
  return undefined
}
