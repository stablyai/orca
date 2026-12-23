import { lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { parse, stringify } from 'smol-toml'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import { writePluginFileAtomically } from '../../plugins/installation/plugin-atomic-file-write'

type TrustLists = { store: Record<string, unknown>; trusted: string[]; untrusted: string[] }

async function readTrustFile(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path)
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
function parseTrustLists(bytes: Buffer | null): TrustLists | null {
  let store: Record<string, unknown>
  try {
    // Vibe's tomllib refuses invalid UTF-8 and a BOM, which Node would substitute or strip.
    const text =
      bytes === null ? '' : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (text.startsWith('\uFEFF')) {
      return null
    }
    store = parse(text)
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
  // Concatenate, not join: `..` must apply after symlinks, as the filesystem resolves it.
  const expanded = /^~(?=$|[\\/])/.test(vibeHome) ? home + vibeHome.slice(1) : vibeHome
  return isAbsolute(expanded) ? `${expanded}${sep}trusted_folders.toml` : null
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
  const resolved = await realpath(configured).catch(() => null)
  // A path that exists but does not resolve is a dangling link; writing would replace it.
  if (!resolved && (await lstat(configured).catch(() => null))) {
    return
  }
  const trustPath = resolved ?? configured
  // Why: concurrent worker launches would otherwise drop each other's grant.
  await runExclusivelyForCodexTrustConfig(trustPath, async () => {
    // A second pass merges a decision Vibe wrote meanwhile.
    // shortcut: Vibe's flock on .trusted_folders.toml.lock is unreachable from Node; a Vibe answer landing between isCurrent and rename is lost. Take the lock if Orca gains flock.
    for (let attempt = 0; attempt < 2; attempt++) {
      const bytes = await readTrustFile(trustPath)
      const lists = parseTrustLists(bytes)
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
        {
          mode: 0o600,
          isCurrent: async () => {
            const now = await readTrustFile(trustPath)
            return bytes === null ? now === null : now !== null && bytes.equals(now)
          }
        }
      )
    }
  })
}
