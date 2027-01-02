import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
  return stdout
}

async function loadTimestamps(cwd: string, dir: string): Promise<Map<string, Date>> {
  const timestamps = new Map<string, Date>()
  try {
    const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim()
    // --cc keeps merges whose conflict resolution edits a page, which a plain log lists without filenames.
    const output = await git(cwd, [
      '-c',
      'core.quotepath=off',
      'log',
      '--cc',
      '--format=commit:%cI',
      '--name-only',
      '--',
      dir
    ])
    let date: Date | undefined
    for (const rawLine of output.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) {
        continue
      }
      if (line.startsWith('commit:')) {
        const parsed = new Date(line.slice('commit:'.length))
        date = Number.isNaN(parsed.getTime()) ? undefined : parsed
        continue
      }
      if (!date) {
        continue
      }
      const file = resolve(root, line)
      if (!timestamps.has(file)) {
        timestamps.set(file, date)
      }
    }
  } catch {
    // Gitless builds leave the date unset instead of guessing one.
  }
  return timestamps
}

export function createGitLastModified(
  dir: string,
  cwd: string = process.cwd()
): (filePath: string) => Promise<Date | undefined> {
  const loaded = loadTimestamps(cwd, dir)
  return async (filePath) => (await loaded).get(resolve(cwd, filePath))
}
