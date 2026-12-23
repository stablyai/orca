import { mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { parse, stringify } from 'smol-toml'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'

type TrustLists = { store: Record<string, unknown>; trusted: string[]; untrusted: string[] }

async function readTrustFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')

// Vibe refuses a file it cannot read or whose lists are not string lists, and never overwrites it.
function parseTrustLists(text: string | null): TrustLists | null {
  let store: Record<string, unknown>
  try {
    store = text === null ? {} : parse(text)
  } catch {
    return null
  }
  const { trusted = [], untrusted = [] } = store
  return isStringList(trusted) && isStringList(untrusted) ? { store, trusted, untrusted } : null
}

/** Vibe resolves `Path(VIBE_HOME).expanduser()`; a store it would not resolve the same way gets no write. */
function vibeTrustFile(home: string, env: Record<string, string | undefined>): string | null {
  const vibeHome = readEnvironmentVariable(env, 'VIBE_HOME')
  if (!vibeHome) {
    return join(home, '.vibe', 'trusted_folders.toml')
  }
  const expanded = /^~(?=$|[\\/])/.test(vibeHome) ? join(home, vibeHome.slice(1)) : vibeHome
  return isAbsolute(expanded) ? join(expanded, 'trusted_folders.toml') : null
}

/** Vibe applies the closest decision on the path or an ancestor (vibe/core/trusted_folders.py). */
function hasClosestDecision(path: string, lists: TrustLists): boolean {
  for (let current = path; ; current = dirname(current)) {
    if (lists.trusted.includes(current) || lists.untrusted.includes(current)) {
      return true
    }
    if (dirname(current) === current) {
      return false
    }
  }
}

/** Vibe 3.x keeps `trusted`/`untrusted` resolved paths in `$VIBE_HOME/trusted_folders.toml`. */
export async function markMistralVibeWorkspaceTrusted(
  workspacePath: string,
  home: string,
  env?: Record<string, string | undefined>
): Promise<void> {
  // Vibe compares Path.resolve() forms, so match its realpath.
  const absPath = await realpath(workspacePath).catch(() => workspacePath)
  const configured = vibeTrustFile(home, env ?? {})
  if (!configured) {
    return
  }
  // Vibe writes through a symlinked store; replacing the link would detach it.
  const trustPath = await realpath(configured).catch(() => configured)
  // Why: concurrent worker launches would otherwise drop each other's grant.
  await runExclusivelyForCodexTrustConfig(trustPath, async () => {
    // A second pass merges a decision Vibe wrote meanwhile; Orca cannot take Vibe's lock.
    for (let attempt = 0; attempt < 2; attempt++) {
      const text = await readTrustFile(trustPath)
      const lists = parseTrustLists(text)
      if (!lists) {
        console.warn(`[agent-trust] skipping unreadable Vibe trust file at ${trustPath}`)
        return
      }
      // Why: a closer "Don't trust" stays the user's answer; a trusted ancestor already covers it.
      if (hasClosestDecision(absPath, lists)) {
        return
      }
      await mkdir(dirname(trustPath), { recursive: true, mode: 0o700 })
      await writePluginFileAtomically(
        trustPath,
        stringify({
          ...lists.store,
          trusted: [...lists.trusted, absPath],
          untrusted: lists.untrusted
        }),
        { mode: 0o600, isCurrent: async () => (await readTrustFile(trustPath)) === text }
      )
    }
  })
}
