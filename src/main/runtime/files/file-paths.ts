export function basenameFromRelativePath(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  return normalized.slice(normalized.lastIndexOf('/') + 1)
}

/** Last segment of a file path on any platform, ignoring trailing separators. */
export function fileBaseName(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/').replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  return index !== -1 ? normalized.slice(index + 1) : normalized
}
