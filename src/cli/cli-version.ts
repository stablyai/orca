import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Node-mode CLI code cannot read the package metadata inside app.asar.
declare const __ORCA_CLI_VERSION__: string | undefined

export function readOrcaCliVersion(runtimeDir = __dirname): string | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(runtimeDir, '..', 'package.json'), 'utf8'))
    const value =
      parsed && typeof parsed === 'object' && 'version' in parsed ? parsed.version : null
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
  } catch {
    // Standalone AOT builds embed the version at compile time when no sibling package.json exists.
  }
  return typeof __ORCA_CLI_VERSION__ === 'string' && __ORCA_CLI_VERSION__.length > 0
    ? __ORCA_CLI_VERSION__
    : null
}
