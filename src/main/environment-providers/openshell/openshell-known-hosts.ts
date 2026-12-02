// Every OpenShell sandbox has a fresh host key; system ssh checks the user's known_hosts, so the
// driver records the key under the sandbox's unique alias and drops it again on destroy.
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'

export function userKnownHostsPath(): string {
  return path.join(homedir(), '.ssh', 'known_hosts')
}

function lineNamesHost(line: string, alias: string): boolean {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) {
    return false
  }
  const fields = trimmed.split(/\s+/)
  // `@cert-authority` / `@revoked` markers put the host list in the second field.
  const hosts = fields[0]?.startsWith('@') ? fields[1] : fields[0]
  const target = alias.toLowerCase()
  return (hosts ?? '')
    .split(',')
    .some((host) => host.toLowerCase() === target || host.toLowerCase() === `[${target}]:22`)
}

/** Drops only plain-text entries naming `alias`; hashed and unrelated lines stay byte-for-byte. */
export function removeHostFromKnownHosts(contents: string, alias: string): string {
  const lines = contents.split('\n')
  const kept = lines.filter((line) => !lineNamesHost(line, alias))
  return kept.length === lines.length ? contents : kept.join('\n')
}

/** Keeps the entries `ssh -o UserKnownHostsFile=<scratch>` wrote for `alias`, one per line. */
export function knownHostEntriesFor(scratch: string, alias: string): string[] {
  return scratch.split('\n').filter((line) => lineNamesHost(line, alias))
}

async function readKnownHosts(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

// In-place writes (not rename) so a symlinked dotfile keeps pointing where the user put it.
export async function recordKnownHostEntries(
  alias: string,
  entries: readonly string[],
  filePath = userKnownHostsPath()
): Promise<void> {
  await forgetKnownHost(alias, filePath)
  const existing = await readKnownHosts(filePath)
  if (existing === null) {
    await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
  }
  const separator = existing && !existing.endsWith('\n') ? '\n' : ''
  await appendFile(filePath, `${separator}${entries.join('\n')}\n`, { mode: 0o600 })
}

export async function forgetKnownHost(
  alias: string,
  filePath = userKnownHostsPath()
): Promise<void> {
  const existing = await readKnownHosts(filePath)
  if (existing === null) {
    return
  }
  const next = removeHostFromKnownHosts(existing, alias)
  if (next !== existing) {
    await writeFile(filePath, next, 'utf8')
  }
}
