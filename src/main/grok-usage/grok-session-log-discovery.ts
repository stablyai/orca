import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isSafeGrokSessionId } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import { isFileMissing } from '#shared/errors/errno-code'

async function directories(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort()
  } catch (error) {
    if (isFileMissing(error)) {
      return []
    }
    throw error
  }
}

async function source(path: string) {
  try {
    const stats = await lstat(path)
    return stats.isFile()
      ? { path, size: stats.size, mtimeMs: stats.mtimeMs, ctimeMs: stats.ctimeMs }
      : null
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
}

async function inspectSession(path: string, sessionId: string) {
  const [updates, usage, summary] = await Promise.all([
    source(join(path, 'updates.jsonl')),
    source(join(path, 'usage.json')),
    source(join(path, 'summary.json'))
  ])
  if (!updates && !usage) {
    return null
  }
  const fingerprint = JSON.stringify(
    [updates, usage, summary].map((file) => file && [file.mtimeMs, file.ctimeMs, file.size])
  )
  return {
    path,
    sessionId,
    updates,
    usage,
    summary,
    fingerprint,
    mtimeMs: Math.max(updates?.mtimeMs ?? 0, usage?.mtimeMs ?? 0)
  }
}

export type GrokSessionLog = NonNullable<Awaited<ReturnType<typeof inspectSession>>>

export async function* discoverGrokSessions(root: string, onError: (error: unknown) => void) {
  for (const bucket of await directories(root)) {
    const dir = join(root, bucket)
    const sessions = await directories(dir).catch(onError)
    if (!sessions) {
      continue
    }
    for (const id of sessions) {
      if (!isSafeGrokSessionId(id)) {
        continue
      }
      const log = await inspectSession(join(dir, id), id).catch(onError)
      if (log) {
        yield log
      }
    }
  }
}
