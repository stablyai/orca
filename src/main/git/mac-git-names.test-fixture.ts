import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { vi } from 'vitest'

/** macOS Git composes every argument before reading it; elsewhere, put a Git that does so on PATH. */
export async function useMacGitNames(root: string): Promise<void> {
  if (process.platform === 'darwin') {
    return
  }
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  const bin = join(root, 'bin')
  await mkdir(bin)
  await writeFile(
    join(bin, 'git'),
    `#!${process.execPath}
const args = process.argv.slice(2).map((arg) => arg.normalize('NFC'))
const run = require('node:child_process').spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' })
process.exit(run.status ?? 1)
`,
    { mode: 0o755 }
  )
  vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`)
}
