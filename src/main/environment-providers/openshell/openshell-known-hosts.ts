// Every OpenShell sandbox has a fresh host key; system ssh checks the user's known_hosts, so the
// driver records the key under the sandbox's unique alias and drops it again on destroy.
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'

export function userKnownHostsPath(): string {
  return path.join(homedir(), '.ssh', 'known_hosts')
}

/** Where a line's host list sits; `@cert-authority` / `@revoked` markers put it in the second field. */
const HOST_LIST = /^(\s*(?:@\S+\s+)?)([^\s#@]\S*)(.*)$/s

function namesHost(host: string, alias: string): boolean {
  const target = alias.toLowerCase()
  return host.toLowerCase() === target || host.toLowerCase() === `[${target}]:22`
}

function lineNamesHost(line: string, alias: string): boolean {
  const hosts = HOST_LIST.exec(line)?.[2] ?? ''
  return hosts.split(',').some((host) => namesHost(host, alias))
}

/** Drops `alias` from plain-text entries, keeping other hosts that share its line; hashed and
 *  unrelated lines stay byte-for-byte. */
export function removeHostFromKnownHosts(contents: string, alias: string): string {
  return contents
    .split('\n')
    .flatMap((line) => {
      const [, lead = '', hosts = '', rest = ''] = HOST_LIST.exec(line) ?? []
      const names = hosts.split(',')
      const kept = names.filter((host) => !namesHost(host, alias))
      if (kept.length === names.length) {
        return [line]
      }
      return kept.length > 0 ? [`${lead}${kept.join(',')}${rest}`] : []
    })
    .join('\n')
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

// One queue per file: every read-modify-write runs alone, so concurrent sandboxes never drop each
// other's lines. Orca's main process is the only writer this can order.
const fileQueues = new Map<string, Promise<void>>()

function withKnownHostsLock(filePath: string, run: () => Promise<void>): Promise<void> {
  const previous = fileQueues.get(filePath) ?? Promise.resolve()
  const next = previous.then(run, run)
  const settled = next.catch(() => undefined)
  fileQueues.set(filePath, settled)
  void settled.then(() => {
    if (fileQueues.get(filePath) === settled) {
      fileQueues.delete(filePath)
    }
  })
  return next
}

async function removeHostLines(alias: string, filePath: string): Promise<string | null> {
  const existing = await readKnownHosts(filePath)
  if (existing === null) {
    return null
  }
  const next = removeHostFromKnownHosts(existing, alias)
  if (next !== existing) {
    await writeFile(filePath, next, 'utf8')
  }
  return next
}

// In-place writes (not rename) so a symlinked dotfile keeps pointing where the user put it.
export function recordKnownHostEntries(
  alias: string,
  entries: readonly string[],
  filePath = userKnownHostsPath()
): Promise<void> {
  return withKnownHostsLock(filePath, async () => {
    const existing = await removeHostLines(alias, filePath)
    if (existing === null) {
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
    }
    const separator = existing && !existing.endsWith('\n') ? '\n' : ''
    await appendFile(filePath, `${separator}${entries.join('\n')}\n`, { mode: 0o600 })
  })
}

export function forgetKnownHost(alias: string, filePath = userKnownHostsPath()): Promise<void> {
  return withKnownHostsLock(filePath, async () => {
    await removeHostLines(alias, filePath)
  })
}
