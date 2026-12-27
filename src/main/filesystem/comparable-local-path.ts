import { resolve } from 'node:path'

// Equality key only: macOS treats NFC/NFD as one folder, Linux does not.
export function comparableLocalPath(value: string): string {
  const normalized = resolve(value)
  if (process.platform === 'win32') {
    return normalized.toLowerCase()
  }
  return process.platform === 'darwin' ? normalized.normalize('NFC') : normalized
}
