import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { LANGUAGE_SERVER_CATALOG } from '../../shared/language-server-catalog'
import type {
  LanguageServerId,
  RepoLanguageServerSettings
} from '../../shared/language-server-types'
import { resolveLoginShellEnvironment } from '../startup/login-shell-environment'
import { resolveCommandOnLocalPath, type ResolveCommandOptions } from '../ipc/command-path-resolver'
import { findInProjectVendorLinks } from './composer-path-package-links'

export type ResolvedLspCommand = { program: string; args: string[]; env: NodeJS.ProcessEnv }
export type ResolvedLspServer = {
  command: ResolvedLspCommand
  initializationOptions: unknown
  /** Project-relative folders the server should not index, on top of its catalog defaults. */
  excludedFolders: string[]
}

export type LspServerCommandDeps = {
  platform: NodeJS.Platform
  loginShellEnv: () => Promise<NodeJS.ProcessEnv>
  resolveOnPath: (command: string, options: ResolveCommandOptions) => Promise<string | null>
  fileExists: (path: string) => Promise<boolean>
  homeDir: () => string
  findVendorLinks: (rootPath: string) => Promise<string[]>
  bundledTypescriptPaths: () => { cliPath: string; tsserverPath: string }
}

export type LspProgramDeps = Pick<
  LspServerCommandDeps,
  'platform' | 'resolveOnPath' | 'fileExists' | 'homeDir'
>

const requireFromMain = createRequire(__filename)

function unpackedPath(path: string): string {
  return path.replace(/app\.asar([/\\])/, 'app.asar.unpacked$1')
}

function installedPackageDir(name: string): string {
  // Why: exports maps can hide package.json; walk the resolver's search dirs instead.
  for (const base of requireFromMain.resolve.paths(name) ?? []) {
    const dir = join(base, name)
    if (existsSync(join(dir, 'package.json'))) {
      return dir
    }
  }
  throw new Error(`${name} is not installed`)
}

export const localProgramDeps: LspProgramDeps = {
  platform: process.platform,
  resolveOnPath: resolveCommandOnLocalPath,
  fileExists: (path) =>
    access(path).then(
      () => true,
      () => false
    ),
  homeDir: homedir
}

const defaultDeps: LspServerCommandDeps = {
  ...localProgramDeps,
  loginShellEnv: () => resolveLoginShellEnvironment(),
  findVendorLinks: findInProjectVendorLinks,
  bundledTypescriptPaths: () => ({
    cliPath: unpackedPath(
      join(installedPackageDir('typescript-language-server'), 'lib', 'cli.mjs')
    ),
    tsserverPath: unpackedPath(join(installedPackageDir('typescript-6'), 'lib', 'tsserver.js'))
  })
}

/** PATH first, so the user's own install wins; then where Orca's Install button put the server. */
export async function resolveServerProgram(
  serverId: LanguageServerId,
  name: string,
  options: ResolveCommandOptions,
  deps: LspProgramDeps
): Promise<string | null> {
  const onPath = await deps.resolveOnPath(name, options)
  const entry = LANGUAGE_SERVER_CATALOG[serverId]
  // Why: on Windows the Git Bash install leaves a PHAR without an extension, which cannot be spawned.
  if (onPath || deps.platform === 'win32' || entry.kind !== 'external') {
    return onPath
  }
  const installed = entry.installedProgramPath
  if (!installed || name !== entry.defaultCommand[0]) {
    return null
  }
  const path = installed.startsWith('~/') ? join(deps.homeDir(), installed.slice(2)) : installed
  return (await deps.fileExists(path)) ? path : null
}

export async function resolveLspServerCommand(
  serverId: LanguageServerId,
  rootPath: string,
  settings: RepoLanguageServerSettings | undefined,
  deps: LspServerCommandDeps = defaultDeps
): Promise<ResolvedLspServer | null> {
  const entry = LANGUAGE_SERVER_CATALOG[serverId]
  if (entry.kind === 'bundled') {
    const { cliPath, tsserverPath } = deps.bundledTypescriptPaths()
    const projectTsserver = join(rootPath, 'node_modules', 'typescript', 'lib', 'tsserver.js')
    // Why: TypeScript 7 ships no tsserver.js, so native-TS projects fall back to the bundled TS 6.
    const path = (await deps.fileExists(projectTsserver)) ? projectTsserver : tsserverPath
    return {
      command: {
        program: process.execPath,
        args: [cliPath, '--stdio'],
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      },
      initializationOptions: { tsserver: { path } },
      excludedFolders: []
    }
  }
  const [name, ...args] = settings?.command?.[serverId] ?? entry.defaultCommand
  const env = await deps.loginShellEnv()
  // Why: version-manager shims pick the project's Ruby from cwd, and win32 needs an absolute program.
  const program = await resolveServerProgram(
    serverId,
    name,
    { env, cwd: rootPath, platform: deps.platform },
    deps
  )
  if (!program) {
    return null
  }
  const excludedFolders = entry.withExcludedFolders ? await deps.findVendorLinks(rootPath) : []
  return {
    command: { program, args, env },
    initializationOptions: entry.initializationOptions,
    excludedFolders
  }
}
