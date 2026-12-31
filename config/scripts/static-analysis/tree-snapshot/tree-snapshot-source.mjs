import fs from 'node:fs'

export const MAX_FILE_BYTES = 4 * 1024 * 1024

// A tracked symlink can point to a pipe with no writer.
const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)

/** Read into the snapshot buffer, or directly when a file was left out of the snapshot. */
export function readSourceFile(file, buffer, offset = 0) {
  let fd
  try {
    fd = fs.openSync(file, READ_FLAGS)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() && !stat.isCharacterDevice()) {
      return null
    }
    if (!buffer && stat.isFile()) {
      return fs.readFileSync(fd)
    }
    if (stat.size > MAX_FILE_BYTES) {
      return null
    }
    // Bound reads from devices too. A link to /dev/null is a valid empty file.
    const bytes = buffer ?? Buffer.allocUnsafe(MAX_FILE_BYTES + 1)
    let size = 0
    while (size <= MAX_FILE_BYTES) {
      const count = fs.readSync(fd, bytes, offset + size, MAX_FILE_BYTES + 1 - size)
      if (count === 0) {
        return bytes.subarray(offset, offset + size)
      }
      size += count
    }
    return null
  } catch {
    // Deleted in the working tree, or a link that leads nowhere.
    return null
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd)
    }
  }
}
