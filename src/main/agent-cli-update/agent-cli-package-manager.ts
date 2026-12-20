// Which npm or bun owns an installed agent CLI, and whether PATH leads to that one.

import { readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'

export type AgentCliPackageManager = {
  kind: 'npm' | 'bun'
  /** The link it made for the command, in its bin folder. */
  link: string
  /** The realpath-resolved owning bin folder containing the manager's link. */
  folder?: string
  /** The realpath-resolved global node_modules directory that owns the installed package. */
  packageRoot?: string
  /** PATH finds the command through that link. */
  commandOnPath: boolean
  /** The manager PATH finds installs into that folder; assumed of a folder without npm (a custom prefix). */
  managerOnPath: boolean
}

// Where each keeps global packages, from the bin folder it links commands into.
const GLOBAL_PACKAGES = [
  ['npm', '../lib/node_modules'],
  ['bun', '../install/global/node_modules']
] as const
// A Homebrew keg or Nix package can hold an npm prefix of its own, which npm doesn't update.
const PACKAGED_PREFIX = /[/\\](?:Cellar|Caskroom|(?:nix|gnu)[/\\]store)[/\\]/

// Named by its real folder, so a linked folder (Homebrew's opt/) can't hide where the target is.
async function linkTarget(link: string): Promise<string> {
  const named = await readlink(link)
  // Not path.resolve: it drops `folder/..` as text, which is wrong when the folder is itself a link.
  const target = isAbsolute(named) ? named : `${await realpath(dirname(link))}/${named}`
  return join(await realpath(dirname(target)), basename(target))
}

async function owningManager(
  folder: string,
  realPath: string
): Promise<{ kind: 'npm' | 'bun'; packageRoot: string } | null> {
  for (const [kind, packages] of GLOBAL_PACKAGES) {
    const packageRoot = await realpath(join(folder, packages)).catch(() => null)
    if (packageRoot && isPathInsideOrEqual(packageRoot, realPath)) {
      return { kind, packageRoot }
    }
  }
  return null
}

/**
 * ~/.local/bin/omp -> <prefix>/bin/omp -> the installed file: the manager's own link is the last one
 * in a bin folder of its. One after that is the package's (Grok's bin/grok -> grok-native).
 */
async function managerLink(
  program: string,
  realPath: string
): Promise<{ kind: 'npm' | 'bun'; link: string; folder: string; packageRoot: string } | null> {
  let found: Awaited<ReturnType<typeof managerLink>> = null
  let link = program
  for (let hops = 0; hops < 8; hops++) {
    const folder = await realpath(dirname(link))
    const owner = await owningManager(folder, realPath)
    found = owner ? { ...owner, link, folder } : found
    const target = await linkTarget(link)
    if (target === realPath) {
      return found
    }
    link = target
  }
  return null
}

async function onPath(name: string, pathEnv: string): Promise<string | null> {
  const found = await resolveCliCommandAsync(name, { pathEnv, installDirAllowed: () => false })
  return isAbsolute(found) ? found : null
}

async function leadsToManager(kind: 'npm' | 'bun', folder: string, pathEnv: string) {
  if (kind === 'bun') {
    // Every bun installs into the same global folder.
    return (await onPath('bun', pathEnv)) !== null || (await onPath('bun', folder)) === null
  }
  // Any npm installs into the prefix of the Node that runs it.
  const [npm, own, first] = await Promise.all([
    onPath('npm', folder),
    onPath('node', folder),
    onPath('node', pathEnv)
  ])
  return !npm || !own || (first !== null && (await realpath(first)) === (await realpath(own)))
}

/** Null for any other install, and for one that isn't a link (a script, a Windows shim). */
export async function agentCliPackageManager(
  program: string,
  realPath: string,
  env: Readonly<Record<string, string>>
): Promise<AgentCliPackageManager | null> {
  if (!/[/\\]node_modules[/\\]/.test(realPath)) {
    return null
  }
  try {
    const owner = await managerLink(program, realPath)
    if (!owner || PACKAGED_PREFIX.test(`${owner.folder}/`)) {
      return null
    }
    const { kind, link, folder, packageRoot } = owner
    const pathEnv = env.PATH ?? ''
    const command = await onPath(basename(link), pathEnv)
    return {
      kind,
      link,
      folder,
      packageRoot,
      commandOnPath: command !== null && (await realpath(dirname(command))) === folder,
      managerOnPath: await leadsToManager(kind, folder, pathEnv)
    }
  } catch {
    return null
  }
}
