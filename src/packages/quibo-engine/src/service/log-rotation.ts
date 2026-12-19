import fs from 'node:fs'

export const LOG_MAX_BYTES = 5 * 1024 * 1024
export const LOG_KEPT = 3

/** Copy then truncate: launchd keeps the file open for appending, so it cannot be renamed. */
export function rotateLog(file: string, maxBytes = LOG_MAX_BYTES, kept = LOG_KEPT): void {
  if (!fs.existsSync(file) || fs.statSync(file).size <= maxBytes) {
    return
  }
  for (let index = kept - 1; index >= 1; index -= 1) {
    if (fs.existsSync(`${file}.${index}`)) {
      fs.renameSync(`${file}.${index}`, `${file}.${index + 1}`)
    }
  }
  fs.copyFileSync(file, `${file}.1`)
  fs.truncateSync(file, 0)
}
