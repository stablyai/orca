import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { claudeProjectBuckets } from '../../../ai-vault/scanners/claude/claude-project-dir-encoding'

/** Claude Code's own per-user temp folder; none on Windows, whose layout is unknown. */
export function claudeTaskOutputRoot(
  env: Readonly<Record<string, string | undefined>>
): string | null {
  const uid = process.getuid?.()
  if (uid === undefined) {
    return null
  }
  // The macOS build ignores the TMPDIR launchd always sets.
  const fallback =
    process.platform === 'darwin' ? '/tmp' : env.TMPDIR || env.TMP || env.TEMP || tmpdir()
  return resolve(env.CLAUDE_CODE_TMPDIR?.trim() || fallback, `claude-${uid}`)
}

/** `<root>/<project>/<session>/tasks/<task>.output`, the project named after the launch folder. */
export async function locateClaudeTaskOutput(
  place: { root: string; cwd: string },
  sessionId: string,
  taskId: string,
  stopped: () => boolean
): Promise<string | null> {
  const real = await realpath(place.cwd).catch(() => place.cwd)
  const projects = new Set([...claudeProjectBuckets(real), ...claudeProjectBuckets(place.cwd)])
  for (const project of projects) {
    if (stopped()) {
      return null
    }
    const file = join(place.root, project, sessionId, 'tasks', `${taskId}.output`)
    if ((await stat(file).catch(() => null))?.isFile()) {
      return file
    }
  }
  return null
}

/** The end of the file only, and only when the file is not the one `seen` names: one stat when
 *  nothing changed, and a long run's output is never held. */
export async function readClaudeTaskOutputTail(
  file: string,
  maxBytes: number,
  seen: string | undefined
): Promise<{ text: string; cut: boolean; seen: string } | null> {
  let handle: FileHandle | undefined
  try {
    const { ino, size, mtimeMs } = await stat(file)
    const now = `${ino}:${size}:${mtimeMs}`
    if (now === seen) {
      return null
    }
    const start = Math.max(0, size - maxBytes)
    const buffer = Buffer.alloc(size - start)
    handle = await open(file, 'r')
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    let first = 0
    // A cut can land inside a character.
    while (start > 0 && first < bytesRead && (buffer[first]! & 0xc0) === 0x80) {
      first += 1
    }
    return { text: buffer.toString('utf8', first, bytesRead), cut: start > 0, seen: now }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
