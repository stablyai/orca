import { readFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'

// Node-mode CLI code cannot read the package metadata inside app.asar.
declare const __ORCA_CLI_VERSION__: string | undefined

function readPackageVersionAt(packageJsonPath: string): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
    const value =
      parsed && typeof parsed === 'object' && 'version' in parsed ? parsed.version : null
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
  } catch {
    // Missing or unreadable sibling package.json falls through to the next source.
  }
  return null
}

function resolvePackagedResourcesPackageJsonPath(): string | null {
  const configuredResources = process.env.ORCA_APP_RESOURCES_PATH?.trim()
  if (configuredResources && isAbsolute(configuredResources)) {
    return join(configuredResources, 'app.asar.unpacked', 'out', 'package.json')
  }
  // Bundled AOT runtime lives at <resourcesDir>/runtime/bun-aot/orca-runtime[.exe], on macOS inside an app bundle there.
  const executableDir = dirname(process.execPath)
  const bunAotDir = executableDir.endsWith('/Orca Agents.app/Contents/MacOS')
    ? dirname(dirname(dirname(executableDir)))
    : executableDir
  const runtimeDir = dirname(bunAotDir)
  if (basename(bunAotDir) === 'bun-aot' && basename(runtimeDir) === 'runtime') {
    return join(dirname(runtimeDir), 'app.asar.unpacked', 'out', 'package.json')
  }
  return null
}

export function readOrcaCliVersion(runtimeDir = __dirname): string | null {
  const embeddedVersion =
    typeof __ORCA_CLI_VERSION__ === 'string' && __ORCA_CLI_VERSION__.length > 0
      ? __ORCA_CLI_VERSION__
      : null
  if (process.env.ORCA_CLI_EMBEDDED_VERSION_ONLY === '1') {
    return embeddedVersion
  }
  const siblingVersion = readPackageVersionAt(join(runtimeDir, '..', 'package.json'))
  if (siblingVersion) {
    return siblingVersion
  }
  const resourcesPackageJson = resolvePackagedResourcesPackageJsonPath()
  if (resourcesPackageJson) {
    const packagedVersion = readPackageVersionAt(resourcesPackageJson)
    if (packagedVersion) {
      return packagedVersion
    }
  }
  return embeddedVersion
}
