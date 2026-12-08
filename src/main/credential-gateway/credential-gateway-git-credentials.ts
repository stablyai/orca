import { runProcess } from '@orca/process-host'

/** The coordinator's own git login for a forge, as its git credential helper keeps it. */
export type ForgeCredential = { username: string; password: string }

const CACHE_MS = 5 * 60_000
const FILL_TIMEOUT_MS = 15_000
const cache = new Map<string, { credential: ForgeCredential; at: number }>()

/** Asks this computer's own git (`git credential fill`) for the forge's login; never prompts,
 *  never logs it. Null when git has none for that host. */
export async function forgeCredential(host: string): Promise<ForgeCredential | null> {
  const cached = cache.get(host)
  if (cached && Date.now() - cached.at < CACHE_MS) {
    return cached.credential
  }
  const result = await runProcess({
    program: 'git',
    args: ['credential', 'fill'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    input: `protocol=https\nhost=${host}\n\n`,
    timeoutMs: FILL_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  }).catch(() => null)
  const output = result?.code === 0 && !result.timedOut ? result.stdout : null
  const fields = new Map<string, string>()
  for (const line of (output ?? '').split('\n')) {
    const split = line.indexOf('=')
    if (split > 0) {
      fields.set(line.slice(0, split), line.slice(split + 1))
    }
  }
  const username = fields.get('username')
  const password = fields.get('password')
  if (!username || !password) {
    return null
  }
  const credential = { username, password }
  cache.set(host, { credential, at: Date.now() })
  return credential
}

export function basicAuthorization(credential: ForgeCredential): string {
  return `Basic ${Buffer.from(`${credential.username}:${credential.password}`).toString('base64')}`
}
