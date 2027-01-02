import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDshSessionFileName, selectDshCanonicalGenerationFiles } from '#shared/dsh-session-log'
import { isFileMissing } from '#shared/errors/errno-code'
import { getDshHome } from '../dsh/dsh-home'
import { isSupportedDshSessionVersion } from '../dsh/dsh-session-transcript'
import type { DshUsageFile } from './types'

async function directories(path: string, root = false): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(path, entry.name))
  } catch (error) {
    if (root && !isFileMissing(error)) {
      throw error
    }
    return []
  }
}

async function canonicalLog(dir: string): Promise<DshUsageFile | undefined> {
  const candidates = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const descriptor = parseDshSessionFileName(entry.name)
    if (!entry.isFile() || !descriptor) {
      continue
    }
    // An unsupported generation supersedes every readable older copy.
    if (!isSupportedDshSessionVersion(descriptor.version)) {
      return
    }
    const path = join(dir, entry.name)
    const { mtimeMs, size } = await stat(path)
    candidates.push({ path, mtimeMs, size })
  }
  return selectDshCanonicalGenerationFiles(candidates)[0]
}

export async function listDshSessionLogs(
  root = join(getDshHome(), 'sessions')
): Promise<DshUsageFile[]> {
  const logs: DshUsageFile[] = []
  for (const cwd of await directories(root, true)) {
    const sessions = await directories(cwd)
    for (let i = 0; i < sessions.length; i += 16) {
      const batch = await Promise.all(
        sessions.slice(i, i + 16).map((dir) => canonicalLog(dir).catch(() => undefined))
      )
      for (const log of batch) {
        if (log) {
          logs.push(log)
        }
      }
    }
  }
  return logs.sort((left, right) => left.path.localeCompare(right.path))
}
