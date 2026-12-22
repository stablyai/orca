import { homedir } from 'node:os'
import { isAbsolute, normalize, relative, resolve } from 'node:path'

export const ADE_DEFAULT_PORT = 6810
export const ADE_DEFAULT_BIND = '127.0.0.1'
export const ADE_SERVICE_NAME = 'persistant-ade.service'

export type AdeProfileInput = {
  homeDir?: string
  rootDir?: string
  dataDir?: string
  runtimeDir?: string
  providerHomeDir?: string
  port?: number
  bind?: string
}

export type AdeProfile = {
  homeDir: string
  rootDir: string
  dataDir: string
  runtimeDir: string
  providerHomeDir: string
  port: number
  bind: string
  serviceName: string
  instanceId: string
}

export type AdeEnvironment = Record<string, string>

const OFFICIAL_ROOTS = ['.orca', '.orca-remote'] as const

function absolute(value: string, base: string): string {
  return isAbsolute(value) ? normalize(value) : resolve(base, value)
}

function isWithin(candidate: string, parent: string): boolean {
  const child = relative(parent, candidate)
  return (
    child === '' ||
    (child !== '..' && !child.startsWith(`..${normalize('/')}`) && !isAbsolute(child))
  )
}

export function isAdePathWithin(candidate: string, parent: string): boolean {
  return isWithin(resolve(candidate), resolve(parent))
}

function assertSeparated(label: string, candidate: string, officialHome: string): void {
  for (const name of OFFICIAL_ROOTS) {
    const official = resolve(officialHome, name)
    if (isWithin(candidate, official) || isWithin(official, candidate)) {
      throw new Error(`${label} must be outside the official Orca directory ${official}`)
    }
  }
}

export function resolveAdeProfile(input: AdeProfileInput = {}): AdeProfile {
  const homeDir = resolve(input.homeDir ?? homedir())
  const rootDir = absolute(input.rootDir ?? '.persistant-ade', homeDir)
  const dataDir = absolute(input.dataDir ?? `${rootDir}/data`, homeDir)
  // ADE keeps a copied runtime package outside the official ~/.orca-remote tree.
  const runtimeDir = absolute(input.runtimeDir ?? `${rootDir}/runtime`, homeDir)
  const providerHomeDir = absolute(input.providerHomeDir ?? `${rootDir}/provider-home`, homeDir)
  const port = input.port ?? ADE_DEFAULT_PORT
  const bind = input.bind ?? ADE_DEFAULT_BIND

  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`ADE port must be an integer between 1024 and 65535, got ${String(port)}`)
  }
  if (port === 6800) {
    throw new Error('ADE cannot use Orca official port 6800')
  }
  if (!bind.trim()) {
    throw new Error('ADE bind address cannot be empty')
  }

  const paths = [
    ['rootDir', rootDir],
    ['dataDir', dataDir],
    ['runtimeDir', runtimeDir],
    ['providerHomeDir', providerHomeDir]
  ] as const
  for (const [label, path] of paths) {
    assertSeparated(label, path, homeDir)
  }
  // rootDir is the parent for the three managed subdirectories by design.
  const managedPaths = paths.filter(([label]) => label !== 'rootDir')
  for (let index = 0; index < managedPaths.length; index += 1) {
    for (let other = index + 1; other < managedPaths.length; other += 1) {
      const [leftLabel, left] = managedPaths[index]
      const [rightLabel, right] = managedPaths[other]
      if (isWithin(left, right) || isWithin(right, left)) {
        throw new Error(`${leftLabel} and ${rightLabel} must be separate directories`)
      }
    }
  }

  return {
    homeDir,
    rootDir,
    dataDir,
    runtimeDir,
    providerHomeDir,
    port,
    bind,
    serviceName: ADE_SERVICE_NAME,
    instanceId: 'persistant-ade'
  }
}

export function buildAdeEnvironment(
  profile: AdeProfile,
  pathValue = process.env.PATH ?? ''
): AdeEnvironment {
  return {
    HOME: profile.providerHomeDir,
    PATH: pathValue,
    PERSISTANT_ADE_HOME: profile.homeDir,
    PERSISTANT_ADE_ROOT: profile.rootDir,
    PERSISTANT_ADE_DATA_ROOT: profile.dataDir,
    PERSISTANT_ADE_RUNTIME_ROOT: profile.runtimeDir,
    PERSISTANT_ADE_PROVIDER_HOME: profile.providerHomeDir,
    ORCA_USER_DATA: profile.dataDir,
    ORCA_USER_DATA_PATH: profile.dataDir,
    ORCA_INSTANCE_ID: profile.instanceId,
    CODEX_HOME: `${profile.providerHomeDir}/.codex`,
    CLAUDE_CONFIG_DIR: `${profile.providerHomeDir}/.claude`
  }
}

function quotePosix(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** Render a shell snippet that selects only the isolated ADE provider environment. */
export function renderAdeShellEnvironment(
  profile: AdeProfile,
  pathValue = process.env.PATH ?? ''
): string {
  return Object.entries(buildAdeEnvironment(profile, pathValue))
    .map(([key, value]) => `export ${key}=${quotePosix(value)}`)
    .join('\n')
}

export function assertAdeEnvironment(
  environment: NodeJS.ProcessEnv,
  officialHomeDir = homedir()
): void {
  const officialData = resolve(officialHomeDir, '.orca')
  const officialRemote = resolve(officialHomeDir, '.orca-remote')
  for (const key of ['ORCA_USER_DATA', 'ORCA_USER_DATA_PATH', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
    const value = environment[key]
    if (!value) {
      throw new Error(`ADE environment is missing ${key}`)
    }
    if (isWithin(resolve(value), officialData) || isWithin(resolve(value), officialRemote)) {
      throw new Error(`${key} points into an official Orca directory: ${value}`)
    }
  }
}
