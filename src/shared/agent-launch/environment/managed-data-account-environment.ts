import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const originalEnvironment = lazyZodSchema(() =>
  z.object({
    XDG_DATA_HOME: z.string().nullable(),
    XDG_STATE_HOME: z.string().nullable(),
    OPENCODE_AUTH_CONTENT: z.string().nullable(),
    OPENCODE_DB: z.string().nullable(),
    VIBE_HOME: z.string().nullable().optional(),
    VIBE_TOKEN_STORE: z.string().nullable().optional(),
    VIBE_TEST_DISABLE_KEYRING: z.string().nullable().optional(),
    MISTRAL_API_KEY: z.literal('').nullable().optional(),
    inlineAuthReference: z.uuid().optional()
  })
)
const ORIGINAL_ENV = 'ORCA_DATA_ACCOUNT_ORIGINAL_ENV'
export const MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS = [
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'OPENCODE_AUTH_CONTENT',
  'OPENCODE_DB',
  'VIBE_HOME',
  'VIBE_TOKEN_STORE',
  'VIBE_TEST_DISABLE_KEYRING',
  'MISTRAL_API_KEY'
] as const

export function captureManagedDataAccountOriginalEnvironment(
  environment: Record<string, string>,
  inlineAuthReference?: string
): void {
  environment[ORIGINAL_ENV] = JSON.stringify({
    ...Object.fromEntries(
      MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS.map((key) => [key, environment[key] ?? null])
    ),
    OPENCODE_AUTH_CONTENT: environment.OPENCODE_AUTH_CONTENT === '' ? '' : null,
    MISTRAL_API_KEY: environment.MISTRAL_API_KEY === '' ? '' : null,
    ...(inlineAuthReference ? { inlineAuthReference } : {})
  })
}

export function restoreManagedDataAccountEnvironment(
  environment: Record<string, string | undefined>,
  restoreOriginal = true,
  resolveInlineAuth?: (reference: string) => string | undefined
): void {
  const provider = environment.ORCA_DATA_ACCOUNT_PROVIDER
  const dataHome = environment.ORCA_DATA_ACCOUNT_DATA_HOME
  if (!dataHome) {
    // A System-store resume marks only the provider.
    if (provider === 'opencode') {
      delete environment.ORCA_DATA_ACCOUNT_PROVIDER
    }
    return
  }
  if (
    provider !== undefined &&
    provider !== 'opencode' &&
    provider !== 'devin' &&
    provider !== 'mistral-vibe'
  ) {
    return
  }
  let original: z.infer<typeof originalEnvironment> | undefined
  try {
    const parsed = originalEnvironment.safeParse(JSON.parse(environment[ORIGINAL_ENV] ?? 'null'))
    if (restoreOriginal && parsed.success) {
      original = parsed.data
    }
  } catch {
    // Older panes have no baseline snapshot; strip only their owned overrides.
  }
  const ownsOpenCode =
    provider === 'opencode' &&
    environment.XDG_DATA_HOME === dataHome &&
    environment.ORCA_DATA_ACCOUNT_STATE_HOME !== undefined &&
    environment.XDG_STATE_HOME === environment.ORCA_DATA_ACCOUNT_STATE_HOME
  const ownsVibe = provider === 'mistral-vibe' && environment.VIBE_HOME === dataHome
  const inlineAuth =
    ownsOpenCode && environment.OPENCODE_AUTH_CONTENT === '' && original?.inlineAuthReference
      ? resolveInlineAuth?.(original.inlineAuthReference)
      : original?.OPENCODE_AUTH_CONTENT
  function restore(
    key: (typeof MANAGED_DATA_ACCOUNT_BASELINE_ENV_KEYS)[number],
    ownedValue: string | undefined
  ): void {
    if (ownedValue === undefined || environment[key] !== ownedValue) {
      return
    }
    const value =
      key === 'OPENCODE_AUTH_CONTENT'
        ? inlineAuth
        : key === 'MISTRAL_API_KEY' && ownsVibe && original?.inlineAuthReference
          ? resolveInlineAuth?.(original.inlineAuthReference)
          : original?.[key]
    if (typeof value === 'string') {
      environment[key] = value
    } else {
      delete environment[key]
    }
  }
  if (ownsVibe) {
    restore('VIBE_HOME', dataHome)
    restore('VIBE_TOKEN_STORE', 'file')
    restore('VIBE_TEST_DISABLE_KEYRING', '1')
    restore('MISTRAL_API_KEY', '')
  }
  if (provider !== 'mistral-vibe') {
    restore('XDG_DATA_HOME', dataHome)
    restore('XDG_STATE_HOME', environment.ORCA_DATA_ACCOUNT_STATE_HOME)
  }
  if (ownsOpenCode) {
    restore('OPENCODE_AUTH_CONTENT', '')
    restore('OPENCODE_DB', 'opencode.db')
  }
  delete environment.ORCA_DATA_ACCOUNT_DATA_HOME
  delete environment.ORCA_DATA_ACCOUNT_STATE_HOME
  delete environment.ORCA_DATA_ACCOUNT_PROVIDER
  delete environment[ORIGINAL_ENV]
}
