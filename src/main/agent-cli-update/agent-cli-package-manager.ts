// Which npm or bun owns an installed agent CLI, and whether PATH leads to that one.

import { readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'

export type AgentCliPackageManager = {
  kind: 'npm' | 'bun'
  /** The link it made for the command, in its bin folder. */
  link: string
  /** PATH finds the command through that link. */
  commandOnPath: boolean
  /** PATH finds the manager in that folder first, or the folder holds none (a custom npm prefix). */
  managerOnPath: boolean
}

// Where each keeps global packages, from the bin folder it links commands into. npm installs into
// the prefix of the Node that runs it, so both have to come from the same folder.
const MANAGERS = [
  { kind: 'npm', packages: '../lib/node_modules', programs: ['npm', 'node'] },
  { kind: 'bun', packages: '../install/global/node_modules', programs: ['bun'] }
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

// ~/.local/bin/omp -> <prefix>/bin/omp -> the installed file: the last link is the manager's own.
async function lastLink(program: string, realPath: string): Promise<string | null> {
  let link = program
  for (let hops = 0; hops < 8; hops++) {
    const target = await linkTarget(link)
    if (target === realPath) {
      return link
    }
    link = target
  }
  return null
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
  const link = await lastLink(program, realPath).catch(() => null)
  const folder = link && (await realpath(dirname(link)).catch(() => null))
  const manager =
    folder &&
    !PACKAGED_PREFIX.test(`${folder}/`) &&
    MANAGERS.find(({ packages }) => isPathInsideOrEqual(join(folder, packages), realPath))
  if (!link || !folder || !manager) {
    return null
  }
  const inFolderFirst = async (name: string, pathEnv: string): Promise<boolean> => {
    const found = await resolveCliCommandAsync(name, { pathEnv, installDirAllowed: () => false })
    return isAbsolute(found) && (await realpath(dirname(found)).catch(() => null)) === folder
  }
  const firstOn = async (pathEnv: string): Promise<boolean> =>
    (await Promise.all(manager.programs.map((name) => inFolderFirst(name, pathEnv)))).every(Boolean)
  const pathEnv = env.PATH ?? ''
  return {
    kind: manager.kind,
    link,
    commandOnPath: await inFolderFirst(basename(link), pathEnv),
    managerOnPath: !(await firstOn(folder)) || (await firstOn(pathEnv))
  }
}
