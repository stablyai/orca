// A CLI a Linux system package owns: it moves only to the version that package manager offers.

import { access, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { compareAppVersions } from '../../shared/app-lifecycle/identity/app-version'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { createAgentCliCachedLookup, type AgentCliCachedLookup } from './agent-cli-cached-lookup'

export type SystemPackage = {
  /** The package's own version; it speaks for the CLI only when the CLI reports the same one. */
  installedVersion: string
  /** The version the upgrade command installs, from the package lists already on this host. */
  candidateVersion: string
  /** What the user runs; the package manager needs root, so Orca can't run it. */
  upgradeCommand: string
}

type Owner = { name: string; installedVersion?: string }
type Manager = {
  owner: (path: string) => [string, string[]]
  /** Null when no package owns the file. */
  readOwner: (stdout: string) => Owner | null
  offer: (name: string) => [string, string[]]
  /** The version on offer, and the installed one when only this answer names it. */
  readOffer: (stdout: string) => { candidateVersion: string | null; installedVersion?: string }
  upgradeCommand: (name: string) => string
}

/** `x.y.z` from a package version, without its epoch or package release; null for any other scheme. */
const cliVersion = (version: string | undefined): string | null =>
  /^(?:\d+:)?(\d+\.\d+\.\d+)(?:-[\w.]+)?$/.exec(version?.trim() ?? '')?.[1] ?? null

const firstLine = (stdout: string): string => stdout.split('\n')[0]?.trim() ?? ''

function owned(name: string | undefined, version?: string): Owner | null {
  const installedVersion = cliVersion(version)
  return name ? { name, ...(installedVersion ? { installedVersion } : {}) } : null
}

// Each query reads local package data only, so a check never waits on a mirror.
export const SYSTEM_PACKAGE_MANAGERS: Record<'pacman' | 'apt' | 'dnf' | 'apk', Manager> = {
  pacman: {
    owner: (path) => ['pacman', ['-Qo', path]],
    readOwner: (stdout) => {
      const match = / is owned by (\S+) (\S+)$/.exec(firstLine(stdout))
      return owned(match?.[1], match?.[2])
    },
    // -dd: without it the answer also lists dependencies the upgrade would pull in.
    offer: (name) => ['pacman', ['-Sddp', '--print-format', '%v', name]],
    readOffer: (stdout) => ({ candidateVersion: cliVersion(firstLine(stdout)) }),
    // Arch supports only whole-system upgrades.
    upgradeCommand: () => 'pacman -Syu'
  },
  apt: {
    owner: (path) => ['dpkg-query', ['-S', path]],
    readOwner: (stdout) => owned(/^([^\s:,]+)(?::[^\s:,]+)?: /.exec(firstLine(stdout))?.[1]),
    offer: (name) => ['apt-cache', ['policy', name]],
    readOffer: (stdout) => ({
      // Without fetched package lists apt names only what is installed.
      candidateVersion: /^\s+-?\d+ (?!\/var\/lib\/dpkg\/status)\S/m.test(stdout)
        ? cliVersion(/^\s*Candidate:\s*(\S+)/m.exec(stdout)?.[1])
        : null,
      installedVersion: cliVersion(/^\s*Installed:\s*(\S+)/m.exec(stdout)?.[1]) ?? undefined
    }),
    upgradeCommand: (name) => `apt update && apt install --only-upgrade ${name}`
  },
  dnf: {
    owner: (path) => ['rpm', ['-qf', '--qf', '%{NAME} %{VERSION}\\n', path]],
    readOwner: (stdout) => {
      const match = /^([\w.+-]+) (\S+)$/.exec(firstLine(stdout))
      return owned(match?.[1], match?.[2])
    },
    offer: (name) => [
      'dnf',
      ['-q', '-C', 'repoquery', '--latest-limit=1', '--qf', '%{version}\\n', name]
    ],
    readOffer: (stdout) => ({ candidateVersion: cliVersion(firstLine(stdout)) }),
    upgradeCommand: (name) => `dnf upgrade --refresh ${name}`
  },
  apk: {
    owner: (path) => ['apk', ['info', '--who-owns', path]],
    readOwner: (stdout) => {
      const match = / is owned by (.+)-(\d[^-]*-r\d+)$/.exec(firstLine(stdout))
      return owned(match?.[1], match?.[2])
    },
    offer: (name) => ['apk', ['policy', name]],
    readOffer: (stdout) => {
      // Each version is followed by the places that carry it; the installed database and `@tag` repositories aren't offers.
      let candidateVersion: string | null = null
      let version: string | null = null
      for (const line of stdout.split('\n')) {
        const heading = /^ {2}(\S+):$/.exec(line)
        if (heading) {
          version = cliVersion(heading[1])
        } else if (version && /^ {4}[^\s@]/.test(line) && !line.includes('lib/apk/db/installed')) {
          if (!candidateVersion || compareAppVersions(version, candidateVersion) > 0) {
            candidateVersion = version
          }
        }
      }
      return { candidateVersion }
    },
    upgradeCommand: (name) => `apk upgrade --update-cache ${name}`
  }
}

const OWNER_TIMEOUT_MS = 5_000
// dnf's first cache-only query on a full workstation can take several seconds.
const OFFER_TIMEOUT_MS = 15_000

async function query(
  [program, args]: [string, string[]],
  timeoutMs: number
): Promise<string | null> {
  const result = await runProcess({
    program,
    args,
    cwd: '/',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' },
    timeoutMs,
    maxOutputBytes: 64 * 1024
  }).catch(() => null)
  if (result?.timedOut) {
    // Thrown so the lookup retries soon instead of remembering "no package" for an hour.
    throw new Error(`${program} did not answer in ${timeoutMs / 1000} s`)
  }
  return result && result.code === 0 ? result.stdout : null
}

async function readSystemPackage(realPath: string): Promise<SystemPackage | null> {
  // An image-based host (Silverblue, Bazzite) refuses its package manager's upgrade.
  if (
    await access('/run/ostree-booted').then(
      () => true,
      () => false
    )
  ) {
    return null
  }
  for (const manager of Object.values(SYSTEM_PACKAGE_MANAGERS)) {
    const answer = await query(manager.owner(realPath), OWNER_TIMEOUT_MS)
    const owner = answer === null ? null : manager.readOwner(answer)
    if (!owner) {
      continue
    }
    const offered = await query(manager.offer(owner.name), OFFER_TIMEOUT_MS)
    const offer = offered === null ? null : manager.readOffer(offered)
    const installedVersion = owner.installedVersion ?? offer?.installedVersion
    if (!offer?.candidateVersion || !installedVersion) {
      return null
    }
    const command = manager.upgradeCommand(owner.name)
    return {
      installedVersion,
      candidateVersion: offer.candidateVersion,
      upgradeCommand: process.getuid?.() === 0 ? command : command.replace(/(^|&& )/g, '$1sudo ')
    }
  }
  return null
}

// Keyed by the installed file as it is now, so an upgrade through the package manager is reread at once.
const lookups = new Map<
  string,
  { stamp: string; lookup: AgentCliCachedLookup<SystemPackage | null> }
>()
let home: Promise<string> | undefined

/** Asked at most hourly per installed file, and only for one outside the user's home on Linux. */
export async function systemPackageFor(
  realPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<SystemPackage | null> {
  if (platform !== 'linux') {
    return null
  }
  // realPath is resolved, so the home it is compared with must be too.
  home ??= realpath(homedir()).catch(() => homedir())
  const homePath = await home
  if (homePath !== '/' && isPathInsideOrEqual(homePath, realPath)) {
    return null
  }
  const file = await stat(realPath).catch(() => null)
  if (!file) {
    return null
  }
  const stamp = `${file.mtimeMs}:${file.size}:${file.ino}`
  let entry = lookups.get(realPath)
  if (entry?.stamp !== stamp) {
    entry = {
      stamp,
      lookup: createAgentCliCachedLookup(`system package of ${realPath}`, () =>
        readSystemPackage(realPath)
      )
    }
    lookups.set(realPath, entry)
  }
  return entry.lookup()
}

/** A forced release refresh also rereads what the package managers offer. */
export function invalidateSystemPackages(): void {
  for (const { lookup } of lookups.values()) {
    lookup.invalidate()
  }
}
