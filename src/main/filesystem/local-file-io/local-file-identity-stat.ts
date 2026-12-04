import { stat } from 'node:fs/promises'

export async function statWithLocalFileIdentity(filePath: string) {
  const entry = await stat(filePath, { bigint: true })
  return {
    size: Number(entry.size),
    isDirectory: entry.isDirectory(),
    mtime: Number(entry.mtimeNs) / 1e6,
    ...(entry.isFile() && entry.ino !== 0n ? { fileIdentity: `${entry.dev}:${entry.ino}` } : {})
  }
}
