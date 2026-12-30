import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { runCliFsReadsAsync } from '#shared/shell/command-resolution/cli-fs-reads'
import { findEveryCliCommand } from '#shared/shell/command-resolution/every-cli-command-lookup'
import { packagedCommandFile } from '#shared/shell/command-resolution/packaged-command-file'
import {
  detectLocalManagedAgentCliPresence,
  resolveSearchPath,
  type CommandOverrideSettings
} from '../agent-hooks/installation/local-agent-cli-presence'
import { dshInstallDirectories } from './dsh-install-directories'
import { readLocalManifest } from './dsh-package-manifest'

/** Ancestor `node_modules` directories matching Node's `Module._nodeModulePaths`, without `createRequire`. */
function nodeModuleSearchDirectories(anchorFile: string): string[] {
  const directories: string[] = []
  let current = dirname(anchorFile)
  while (true) {
    if (basename(current) !== 'node_modules') {
      directories.push(join(current, 'node_modules'))
    }
    const parent = dirname(current)
    if (parent === current) {
      break
    }
    current = parent
  }
  const nodePath = process.env.NODE_PATH
  if (nodePath) {
    for (const entry of nodePath.split(delimiter)) {
      if (entry.length > 0) {
        directories.push(entry)
      }
    }
  }
  const home = homedir()
  if (home) {
    directories.push(join(home, '.node_modules'), join(home, '.node_libraries'))
  }
  return directories
}

/** False unless the command leads to a DSH package that provably resolves none of `packages`. */
async function installationLacksPackages(
  command: string,
  packages: readonly string[]
): Promise<boolean> {
  try {
    const entry = await packagedCommandFile(command)
    if (!entry) {
      return false
    }
    // DSH anchors its own packages at the manifest one level above its real entry file.
    const anchor = join(dirname(await realpath(entry)), '..', 'package.json')
    const manifest = await readLocalManifest(anchor)
    if (typeof manifest === 'string' || manifest.name !== '@deepseek-ai/dsh') {
      return false
    }
    const searchDirectories = nodeModuleSearchDirectories(anchor)
    const candidates = packages.flatMap((pkg) =>
      searchDirectories.map((directory) => join(directory, pkg, 'package.json'))
    )
    const copies = await Promise.all(candidates.map(readLocalManifest))
    return copies.every((copy) => copy === 'absent')
  } catch {
    return false
  }
}

/** DSH offers every profile the packages of the installation running it, so each one must lack them. */
export async function dshInstallationsLackPackages(
  packages: readonly string[],
  settings?: CommandOverrideSettings
): Promise<boolean> {
  const searchPath = await resolveSearchPath()
  const pathEnv = [
    searchPath,
    ...dshInstallDirectories({ env: process.env, homePath: homedir() })
  ].join(delimiter)
  // No default candidates, so this finds only the user's custom command.
  const { dsh: custom } = await detectLocalManagedAgentCliPresence(
    [{ agent: 'dsh', tuiAgent: 'dsh', executableCandidates: [] }],
    settings,
    { pathEnv: searchPath }
  )
  if (custom?.state === 'unknown') {
    return false
  }
  const commands = await runCliFsReadsAsync(findEveryCliCommand('dsh', pathEnv))
  if (custom?.executablePath) {
    commands.push(custom.executablePath)
  }
  const lacking = await Promise.all(
    commands.map((command) => installationLacksPackages(command, packages))
  )
  return lacking.length > 0 && lacking.every(Boolean)
}
