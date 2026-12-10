import { lstat, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { parse, type ParseError } from 'jsonc-parser'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'

const MAX_FILE_BYTES = 256 * 1024
const CONFLICTING_ENV =
  /^(?:CODEBUDDY|WORKBUDDY)_(?:AUTH(?:_|$)|API_KEY(?:_|$)|BASE_URL$|CREDENTIALS(?:_|$)|CONFIG_DIR$|HOME$|INTERNET_ENVIRONMENT$)/
const PlaintextSession = lazyZodSchema(() =>
  z.object({
    auth: z.object({
      domain: z.enum(['codebuddy.cn', 'www.codebuddy.cn']),
      accessToken: z
        .string()
        .max(8192)
        .regex(/^[A-Za-z0-9._~+/-]+=*$/)
    }),
    account: z.object({
      uid: z.union([z.string().regex(/^\d{1,32}$/), z.number().int().positive()]),
      enterpriseId: z.union([z.literal(''), z.literal(0), z.null()]).optional()
    })
  })
)

export function parseCodeBuddyCnSession(input: unknown): { uid: string; token: string } | null {
  const parsed = PlaintextSession.safeParse(input)
  return parsed.success
    ? { uid: String(parsed.data.account.uid), token: parsed.data.auth.accessToken }
    : null
}

export function hasCodeBuddyAuthOverride(env: object): boolean {
  return Object.keys(env).some((key) => CONFLICTING_ENV.test(key.toUpperCase()))
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (isMissing(error)) {
      return false
    }
    throw error
  }
}

async function readSmallFile(path: string): Promise<string | null> {
  const entry = await lstat(path).catch((error: unknown) => {
    if (isMissing(error)) {
      return null
    }
    throw error
  })
  if (!entry) {
    return null
  }
  if (!entry.isFile() || entry.size > MAX_FILE_BYTES) {
    throw new Error('Unsupported CodeBuddy credential or settings file')
  }
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    if (bytesRead > MAX_FILE_BYTES || bytesRead !== (await handle.stat()).size) {
      throw new Error('Unsupported CodeBuddy credential or settings file')
    }
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await handle.close()
  }
}

function showsAuthOverride(settingsText: string): boolean {
  const errors: ParseError[] = []
  const settings: unknown = parse(settingsText, errors, { allowTrailingComma: true })
  if (errors.length || !settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return true
  }
  return (
    'apiKeyHelper' in settings ||
    ('env' in settings &&
      (!settings.env ||
        typeof settings.env !== 'object' ||
        Array.isArray(settings.env) ||
        hasCodeBuddyAuthOverride(settings.env)))
  )
}

export async function readCodeBuddyCnSession(readLaunchOverride: () => boolean) {
  if (process.platform !== 'win32') {
    return { status: 'unsupported-platform' } as const
  }
  if (readLaunchOverride() || hasCodeBuddyAuthOverride(process.env)) {
    return { status: 'overridden' } as const
  }
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData || !isAbsolute(localAppData) || !/^[A-Za-z]:[\\/]/.test(localAppData)) {
    return { status: 'unsupported-session' } as const
  }
  try {
    const settings = await readSmallFile(join(homedir(), '.codebuddy', 'settings.json'))
    if (settings !== null && showsAuthOverride(settings)) {
      return { status: 'overridden' } as const
    }
    const path = join(
      localAppData,
      'CodeBuddyExtension',
      'Data',
      'Public',
      'auth',
      'Tencent-Cloud.coding-copilot.info'
    )
    if (await fileExists(`${path}.logged-out`)) {
      return { status: 'missing-session' } as const
    }
    const text = await readSmallFile(path)
    if (text === null || (await fileExists(`${path}.logged-out`))) {
      return { status: 'missing-session' } as const
    }
    const session = parseCodeBuddyCnSession(JSON.parse(text))
    return session
      ? ({ status: 'ok', ...session } as const)
      : ({ status: 'unsupported-session' } as const)
  } catch {
    return { status: 'unsupported-session' } as const
  }
}
