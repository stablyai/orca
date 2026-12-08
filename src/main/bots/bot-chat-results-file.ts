import { isUtf8 } from 'node:buffer'
import { link, lstat, open, readFile, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { durableWriteTempPath, syncDirectory } from '../filesystem/durable-file-write'

export type ResultsFile = {
  text: string
  mtime: number
  inode: number
  device: number
  mode: number
}

export async function readResultsFile(path: string): Promise<ResultsFile | null> {
  try {
    const stat = await lstat(path)
    if (!stat.isFile()) {
      throw new Error('Bot result list is not a regular file')
    }
    const bytes = await readFile(path)
    if (!isUtf8(bytes) || bytes.includes(0)) {
      throw new Error('Bot result list is not UTF-8 text')
    }
    return {
      text: bytes.toString('utf8'),
      mtime: stat.mtimeMs,
      inode: stat.ino,
      device: stat.dev,
      mode: stat.mode & 0o777
    }
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Hold the shared local file write lock through publication. An external write can still race rename. */
export async function publishBotResults(
  path: string,
  content: string,
  expected: ResultsFile | null
): Promise<boolean> {
  const directory = dirname(path)
  const temp = durableWriteTempPath(join(directory, `.${basename(path)}`))
  const file = await open(temp, 'wx', expected?.mode ?? 0o666)
  try {
    try {
      await file.writeFile(content, 'utf8')
      if (expected && process.platform !== 'win32') {
        await file.chmod(expected.mode)
      }
      await file.sync()
    } finally {
      await file.close()
    }
    if (expected) {
      const current = async (): Promise<boolean> => {
        const actual = await readResultsFile(path)
        return (
          actual !== null &&
          actual.device === expected.device &&
          actual.inode === expected.inode &&
          actual.mtime === expected.mtime &&
          actual.mode === expected.mode &&
          actual.text === expected.text
        )
      }
      if (!(await renameFileWithWindowsRetryAsync(temp, path, current))) {
        return false
      }
    } else {
      // A same-directory hard link publishes all bytes at once and cannot take an occupied name.
      try {
        await link(temp, path)
      } catch (error) {
        if (errnoCodeOrUnknown(error) === 'EEXIST') {
          return false
        }
        throw error
      }
    }
    await syncDirectory(directory)
    return true
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}
