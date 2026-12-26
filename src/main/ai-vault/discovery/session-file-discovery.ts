import { dirname, extname, join, relative } from 'node:path'
import type { AiVaultScanOptions } from '../session-scanner-types'
import type { AiVaultAgentSource } from './session-scanner-agent-sources'

export function isDiscoverableSessionFile(
  source: AiVaultAgentSource,
  rootDir: string,
  filePath: string,
  options: AiVaultScanOptions
): boolean {
  if (!source.extensions.includes(extname(filePath).toLowerCase())) {
    return false
  }
  if (source.filePredicate && !source.filePredicate(filePath, rootDir, options)) {
    return false
  }
  const { directoryPredicate } = source
  if (!directoryPredicate) {
    return true
  }
  // Match walkSessionFiles: root children have depth 0.
  return pathSegments(relative(rootDir, dirname(filePath)))
    .filter(Boolean)
    .every((name, depth, names) =>
      directoryPredicate(name, depth, join(rootDir, ...names.slice(0, depth)), options)
    )
}

export function pathSegments(filePath: string): string[] {
  return filePath.split(/[\\/]/)
}
