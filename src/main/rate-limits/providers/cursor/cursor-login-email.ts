import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { getCursorCliConfigPath } from './cursor-auth-paths'

const cliEmailSchema = lazyZodSchema(() =>
  z.object({
    authInfo: z
      .object({ email: z.unknown(), authId: z.unknown(), displayName: z.unknown() })
      .partial()
      .optional()
  })
)

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

type CursorLoginSession = {
  token: { subject: string }
}

export function parseCursorCliIdentity(text: string, subject: string | undefined) {
  const parsed = cliEmailSchema.safeParse(JSON.parse(text))
  const info = parsed.success ? parsed.data.authInfo : undefined
  return subject && nonEmpty(info?.authId) === subject
    ? { email: nonEmpty(info?.email), displayName: nonEmpty(info?.displayName) }
    : { email: null, displayName: null }
}

async function emailBoundToSubject(configPath: string, subject: string): Promise<string | null> {
  try {
    return parseCursorCliIdentity(await readFile(configPath, 'utf8'), subject).email
  } catch {
    return null
  }
}

/** Only the CLI config bound to the selected token can attest to its email. */
export async function cursorSessionLoginEmail(
  session: CursorLoginSession,
  configPath = getCursorCliConfigPath()
): Promise<string | null> {
  const subject = session.token.subject.trim()
  if (!subject) {
    return null
  }
  const bound = await emailBoundToSubject(configPath, subject)
  if (bound || configPath !== getCursorCliConfigPath()) {
    return bound
  }
  const fallbackPath = join(homedir(), '.cursor', 'cli-config.json')
  return fallbackPath === configPath ? null : emailBoundToSubject(fallbackPath, subject)
}
