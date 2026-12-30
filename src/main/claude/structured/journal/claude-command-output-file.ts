import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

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

/** `<root>/<project>/<session>/tasks/<task>.output`; the project's folder name is Claude's own. */
export async function locateClaudeTaskOutput(
  root: string,
  sessionId: string,
  taskId: string
): Promise<string | null> {
  const projects = await readdir(root).catch(() => [])
  for (const project of projects) {
    const file = join(root, project, sessionId, 'tasks', `${taskId}.output`)
    if ((await stat(file).catch(() => null))?.isFile()) {
      return file
    }
  }
  return null
}

/** The end of the file only: a long run's output is never held. */
export async function readClaudeTaskOutputTail(
  file: string,
  maxBytes: number
): Promise<{ text: string; size: number } | null> {
  let handle: FileHandle | undefined
  try {
    handle = await open(file, 'r')
    const { size } = await handle.stat()
    const start = Math.max(0, size - maxBytes)
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    let first = 0
    // A cut can land inside a character.
    while (start > 0 && first < bytesRead && (buffer[first]! & 0xc0) === 0x80) {
      first += 1
    }
    return { text: buffer.toString('utf8', first, bytesRead), size }
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
