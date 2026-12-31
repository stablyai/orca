import { statSync } from 'node:fs'

/** Moves on every write, even one that is undone, so it shows whether a file was read as it was hashed. */
export function changeStamp(file) {
  const info = statSync(file, { throwIfNoEntry: false })
  return info ? `${info.ino}:${info.size}:${info.ctimeMs}` : null
}
