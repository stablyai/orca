// A CLI a Nix configuration declares (home-manager, nix-darwin, NixOS): the configuration pins its
// version, and only a rebuild of it moves that.

import { readlink, realpath } from 'node:fs/promises'
import { delimiter, posix } from 'node:path'
import { isDrvfsLinuxPath } from '../../shared/file-access/wsl-paths'
import type { ManagedPackage } from './agent-cli-own-install'

const STORE_PATH = /\/nix\/store\/[0-9a-z]{32}-[^/]+\//
// A NixOS or nix-darwin user's packages (home-manager's too, as a module), the system's, and
// standalone home-manager's.
const CONFIGURATION_PROFILE =
  /\/(?:etc\/profiles\/per-user\/[^/]+|run\/current-system\/sw|nix\/store\/[0-9a-z]{32}-(?:system|home-manager)-path)(?:\/|$)/
// Linux's limit on links in one lookup.
const MAX_LINKS = 40

/** Each link a lookup of `path` follows, folder links included: where it sits, and what it names. */
async function linksFollowed(path: string): Promise<string[]> {
  const followed: string[] = []
  const pending = path.split('/').toReversed()
  let at = ''
  while (pending.length > 0 && followed.length < MAX_LINKS * 2) {
    const part = pending.pop()
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      at = at.slice(0, at.lastIndexOf('/'))
      continue
    }
    const next = `${at}/${part}`
    // Each link names the next, so they are read in turn.
    const target = await readlink(next).catch(() => null)
    if (target === null) {
      at = next
      continue
    }
    followed.push(next, target)
    pending.push(...target.split('/').toReversed())
    if (target.startsWith('/')) {
      at = ''
    }
  }
  return followed
}

// A system profile is named on PATH itself; home-manager's shows only past the user's profile link.
async function isDeclaredByConfiguration(command: string): Promise<boolean> {
  return (
    CONFIGURATION_PROFILE.test(command) ||
    (await linksFollowed(command)).some((path) => CONFIGURATION_PROFILE.test(path))
  )
}

// Other commands on PATH that run this very file; a hand-made ~/.local/bin link skips the profile.
async function sameFileOnPath(program: string, realPath: string, pathEnv: string) {
  const name = posix.basename(program)
  const commands = new Set(
    pathEnv
      .split(delimiter)
      // A Windows drive under WSL holds no Nix profile, and each lookup there crosses to Windows.
      .filter((folder) => posix.isAbsolute(folder) && !isDrvfsLinuxPath(folder))
      .map((folder) => posix.join(folder, name))
  )
  commands.delete(posix.join(program))
  const found = await Promise.all(
    [...commands].map(async (command) =>
      (await realpath(command).catch(() => null)) === realPath ? command : null
    )
  )
  return found.filter((command): command is string => command !== null)
}

/**
 * Null unless a profile on PATH that only a configuration's rebuild writes holds this very file.
 * `nix profile`, `nix-env` and `nix shell` installs can't be told apart, so they stay as found.
 */
export async function nixConfigurationPackage(
  program: string,
  realPath: string,
  pathEnv: string
): Promise<ManagedPackage | null> {
  if (!STORE_PATH.test(realPath)) {
    return null
  }
  const declared =
    (await isDeclaredByConfiguration(program)) ||
    (
      await Promise.all(
        (await sameFileOnPath(program, realPath, pathEnv)).map(isDeclaredByConfiguration)
      )
    ).includes(true)
  // The installed version is always latest, so no update row ever shows this.
  return declared
    ? {
        candidateVersion: (installed) => Promise.resolve(installed),
        upgradeCommand: 'Rebuild your Nix configuration'
      }
    : null
}
