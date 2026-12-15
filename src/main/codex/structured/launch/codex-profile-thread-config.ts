import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import {
  codexProfileFileName,
  codexProfileInvalidMessage,
  codexProfileMissingMessage,
  isCodexProfileName
} from '../../../../shared/agent-launch/startup/codex-profile'
import { codexProfileUnreadableMessage } from '../../configuration/homes/codex-managed-home-profiles'

/**
 * The settings a Codex chat thread runs with for `profile`. Codex refuses `--profile` on its app
 * server, so a chat sends the profile file as each thread's config, which Codex layers over
 * config.toml as it layers the file for `codex --profile`. A missing file refuses the chat: Codex
 * would otherwise run the thread on its default provider.
 */
export async function readCodexProfileThreadConfig(
  codexHome: string,
  profile: string
): Promise<Record<string, unknown>> {
  if (!isCodexProfileName(profile)) {
    throw new Error(codexProfileInvalidMessage(profile))
  }
  const file = join(codexHome, codexProfileFileName(profile))
  const text = await readCodexProfileFile(profile, file)
  try {
    return parseToml(text)
  } catch (error) {
    throw new Error(
      `Codex profile "${profile}" could not be read: ${file} is not valid TOML (${error instanceof Error ? error.message : String(error)}). Orca did not start Codex.`
    )
  }
}

/** Opens the profile once and reads the object it checked, so a file swapped for a FIFO after the
 *  check is never read. O_NONBLOCK keeps the open of a FIFO from waiting for a writer. The open
 *  follows links, as a profile that Orca linked into a managed home needs. */
async function readCodexProfileFile(profile: string, file: string): Promise<string> {
  // Windows has no O_NONBLOCK, and no FIFO at a file path.
  const handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0)).catch(
    (error: NodeJS.ErrnoException) => {
      // Windows refuses to open a folder; elsewhere the descriptor check below refuses it.
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR') {
        throw new Error(codexProfileMissingMessage(profile, file))
      }
      throw new Error(codexProfileUnreadableMessage(profile, file, error))
    }
  )
  try {
    if (!(await handle.stat()).isFile()) {
      throw new Error(codexProfileMissingMessage(profile, file))
    }
    return await handle.readFile('utf8').catch((error: NodeJS.ErrnoException) => {
      throw new Error(codexProfileUnreadableMessage(profile, file, error))
    })
  } finally {
    await handle.close()
  }
}

function isTomlTable(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  )
}

function flattenProfileTable(
  table: Record<string, unknown>,
  prefix: string,
  into: Record<string, unknown>
): void {
  for (const [key, value] of Object.entries(table)) {
    const path = prefix ? `${prefix}.${key}` : key
    const keys = isTomlTable(value) ? Object.keys(value) : []
    // Codex splits an override path on '.', so a table with a dotted key stays whole at its path.
    if (isTomlTable(value) && keys.length > 0 && !keys.some((child) => child.includes('.'))) {
      flattenProfileTable(value, path, into)
    } else {
      into[path] = value
    }
  }
}

function overridePathsOverlap(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)
}

/** `table` with `value` at `segments`, copying each level so the profile's tables stay as read. */
function withValueAt(
  table: Record<string, unknown>,
  segments: string[],
  value: unknown
): Record<string, unknown> {
  const [segment = '', ...rest] = segments
  const child = table[segment]
  return {
    ...table,
    [segment]: rest.length === 0 ? value : withValueAt(isTomlTable(child) ? child : {}, rest, value)
  }
}

/**
 * The one config a thread opens with: the profile as dotted leaf keys, then Orca's keys. Codex
 * applies the keys in no fixed order and a table replaces what it lands on, so each path keeps one
 * value, Orca's: an Orca key under a profile table sent whole is set inside that table, and any
 * other profile key at, under or above one of Orca's paths is left out.
 */
export function codexProfileConfigUnderOrca(
  profileConfig: Record<string, unknown> | undefined,
  orcaConfig: Record<string, unknown>
): Record<string, unknown> {
  const profileLeaves: Record<string, unknown> = {}
  flattenProfileTable(profileConfig ?? {}, '', profileLeaves)
  const orcaKeys = { ...orcaConfig }
  for (const [orcaPath, value] of Object.entries(orcaConfig)) {
    // Only an empty table or one with a dotted child name is still a table among the leaves.
    const holder = Object.keys(profileLeaves).find(
      (path) =>
        orcaPath.startsWith(`${path}.`) &&
        isTomlTable(profileLeaves[path]) &&
        !Object.keys(orcaConfig).some((other) => path === other || path.startsWith(`${other}.`))
    )
    const holderTable = holder === undefined ? undefined : profileLeaves[holder]
    if (holder !== undefined && isTomlTable(holderTable)) {
      profileLeaves[holder] = withValueAt(
        holderTable,
        orcaPath.slice(holder.length + 1).split('.'),
        value
      )
      delete orcaKeys[orcaPath]
    }
  }
  const orcaPaths = Object.keys(orcaKeys)
  const kept = Object.entries(profileLeaves).filter(
    ([path]) => !orcaPaths.some((orcaPath) => overridePathsOverlap(path, orcaPath))
  )
  return { ...Object.fromEntries(kept), ...orcaKeys }
}
