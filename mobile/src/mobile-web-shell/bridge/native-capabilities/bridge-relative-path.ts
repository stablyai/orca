export function isSafeBridgeRelativePath(relativePath: string): boolean {
  if (
    !relativePath ||
    relativePath.includes('\0') ||
    relativePath.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(relativePath)
  ) {
    return false
  }
  return relativePath
    .replace(/\\/g, '/')
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..')
}
