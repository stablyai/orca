/** Read existing SSH trust sources without writing other tools' known_hosts files. */
import { access, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import { parseKnownHosts, type KnownHostsEntry } from './ssh-known-hosts'

/** OpenSSH's explicit opt-out for one list; the other list still applies. */
const EXPLICIT_NONE = 'none'

export const HOST_KEY_SOURCE_READ_TIMEOUT_MS = 5_000

/** Used when `ssh -G` told us nothing — never "no trust source". */
export function defaultKnownHostsFiles(): string[] {
  const home = homedir()
  return [join(home, '.ssh', 'known_hosts'), join(home, '.ssh', 'known_hosts2')]
}

/** Path-rejoin stats must stay async: slow NFS/SMB mounts cannot block main while its caller enforces a read deadline. */
export async function resolveKnownHostsFiles(
  resolved: SshResolvedConfig | null
): Promise<string[]> {
  const reported = resolved
    ? [...resolved.userKnownHostsFiles, ...resolved.globalKnownHostsFiles]
    : []
  // Missing probe output must fall back to normal trust sources, never erase prior verification.
  if (reported.length === 0) {
    return defaultKnownHostsFiles()
  }
  return resolveKnownHostsFileList(reported, { ignoreAccessErrors: true })
}

/** Measured OpenSSH10.2p1 prints space-containing paths unquoted. Rejoin the longest existing token runs, including mixed spaced/ordinary files, or missed trust files can make changed keys look like first contact. */
export async function resolveKnownHostsFileList(
  reported: readonly string[],
  { signal, ignoreAccessErrors }: { signal?: AbortSignal; ignoreAccessErrors?: boolean }
): Promise<string[]> {
  const paths = reported.filter((path) => path !== EXPLICIT_NONE)
  if (paths.length < 2) {
    return [...paths]
  }
  const rejoined: string[] = []
  let index = 0
  while (index < paths.length) {
    // Prefer the longest existing path; preserve an unmatched single token as absent rather than inventing a path.
    let consumed = 0
    for (let end = paths.length; end > index; end -= 1) {
      signal?.throwIfAborted()
      const candidate = paths.slice(index, end).join(' ')
      if (await exists(candidate, end > index + 1, ignoreAccessErrors)) {
        rejoined.push(candidate)
        consumed = end - index
        break
      }
    }
    if (consumed === 0) {
      rejoined.push(paths[index])
      consumed = 1
    }
    index += consumed
  }
  return [...new Set(rejoined)]
}

async function exists(
  path: string,
  speculative: boolean,
  ignoreAccessErrors?: boolean
): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    // Joining two legal filenames may exceed NAME_MAX. Still surface errors for a real path.
    if (
      ignoreAccessErrors ||
      code === 'ENOENT' ||
      code === 'ENOTDIR' ||
      (speculative && code === 'ENAMETOOLONG')
    ) {
      return false
    }
    throw error
  }
}

type KnownHostsEvidence = {
  entries: KnownHostsEntry[]
  /** Count existing unreadable sources separately from normal absence; withheld evidence must never become durable new trust. */
  unreadableFileCount: number
}

export async function loadKnownHostsEvidence(
  files: readonly string[]
): Promise<KnownHostsEvidence> {
  const { entries, unreadableFileCount } = await readKnownHostsSnapshot(files)
  return { entries, unreadableFileCount }
}

/** The OpenSSH handoff must publish the same revision that supplied its decisions. */
export async function readKnownHostsSnapshot(files: readonly string[]) {
  const perFile = await Promise.all(
    files.map(async (path) => {
      try {
        return { text: await readFile(path, 'utf8'), unreadable: false }
      } catch (err) {
        const absent = (err as NodeJS.ErrnoException).code === 'ENOENT'
        return { text: '', unreadable: !absent }
      }
    })
  )
  const text = perFile
    .map(({ text }) => (text && !text.endsWith('\n') ? `${text}\n` : text))
    .join('')
  const revocations = text.split('\n').filter((line) => /^[ \t]*@revoked[ \t]/.test(line))
  return {
    text,
    revocations: revocations.map((line) => `${line}\n`).join(''),
    entries: parseKnownHosts(text),
    unreadableFileCount: perFile.filter((file) => file.unreadable).length
  }
}

/** Key by HostKeyAlias or the dialed host after HostName resolution, never the Orca label; bastion loopback connections depend on the alias. */
export function resolveKnownHostsLookupHost(
  resolved: SshResolvedConfig | null,
  dialedHost: string
): { host: string; isHostKeyAlias: boolean } {
  // ssh -G can echo an unknown Orca label as hostname; dialedHost already has real HostName resolution and cannot hide existing trust.
  const alias = resolved?.hostKeyAlias
  // Alias lookups never append ports; a stale bracketed alias could otherwise block the real bare lookup.
  return alias ? { host: alias, isHostKeyAlias: true } : { host: dialedHost, isHostKeyAlias: false }
}
