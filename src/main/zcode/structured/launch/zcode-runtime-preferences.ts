import { readFile, stat } from 'node:fs/promises'

/** Newer preferences an older ZCode refuses outright, failing the session that asked for them. */
const NEWER_PREFERENCES = [
  'toolSearchMode',
  'totalTokensReminderEnabled',
  'agentAlwaysBackgroundEnabled'
] as const
export type ZcodeNewerPreference = (typeof NEWER_PREFERENCES)[number]

const unknownByBundle = new Map<string, Promise<readonly ZcodeNewerPreference[]>>()

async function scanBundle(path: string): Promise<readonly ZcodeNewerPreference[]> {
  const source = await readFile(path)
  // A bytecode loader names no preference at all, which says nothing about what it accepts.
  return source.includes('nativeSearchEnhancementsEnabled')
    ? NEWER_PREFERENCES.filter((key) => !source.includes(key))
    : []
}

/** The newer preferences the ZCode runtime at `path` has never heard of; read once per build. */
export async function unknownZcodePreferences(
  path: string
): Promise<readonly ZcodeNewerPreference[]> {
  try {
    const { mtimeMs, size } = await stat(path)
    const key = `${path}\u0000${mtimeMs}\u0000${size}`
    let scan = unknownByBundle.get(key)
    if (!scan) {
      scan = scanBundle(path)
      unknownByBundle.set(key, scan)
      scan.catch(() => unknownByBundle.delete(key))
    }
    return await scan
  } catch {
    return []
  }
}

/** Orca's answer to `session/requestRuntimePreferences`, without keys this runtime refuses. */
export function zcodeRuntimePreferences(
  unknown: readonly ZcodeNewerPreference[] = [],
  { alwaysBackground = true }: { alwaysBackground?: boolean } = {}
): Record<string, unknown> {
  const preferences: Record<string, unknown> = {
    askUserQuestionAutoResolutionEnabled: false,
    memoryEnabled: false,
    nativeSearchEnhancementsEnabled: false,
    toolSearchMode: 'off',
    totalTokensReminderEnabled: false,
    agentAlwaysBackgroundEnabled: alwaysBackground
  }
  for (const key of unknown) {
    delete preferences[key]
  }
  return preferences
}
