import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runAutomationPrecheck } from './precheck-runner'

const directories: string[] = []
const strays: number[] = []

afterEach(() => {
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})

// The root runs until the timeout's tree kill. Its grandchild holds the inherited pipes, and its parent
// exits at once, so the tree kill can't walk to it: like a `start /b` orphan of a shell that is still running.
const ROOT_WITH_ORPHANED_GRANDCHILD = `
const { spawn } = require('node:child_process')
const hold = "setTimeout(() => {}, 60000)"
const spawnHolder = "const g = require('node:child_process').spawn(process.execPath, ['-e', " +
  JSON.stringify(hold) + "], { stdio: 'inherit', detached: true }); process.stdout.write('grandchild:' + g.pid + '\\\\n'); g.unref()"
spawn(process.execPath, ['-e', spawnHolder], { stdio: 'inherit' })
setInterval(() => {}, 1000)
`

// Waits out the precheck's 10 s timeout, which leaves room for slow process creation under load.
it.runIf(process.platform === 'win32')(
  'settles a timed-out precheck whose shell exits after the tree kill while an orphan holds its pipes',
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-precheck-'))
    directories.push(directory)
    const script = join(directory, 'root.cjs')
    writeFileSync(script, ROOT_WITH_ORPHANED_GRANDCHILD)

    const result = await runAutomationPrecheck({
      precheck: { command: `"${process.execPath}" "${script}"`, timeoutSeconds: 10 },
      target: { type: 'local', cwd: tmpdir() }
    })
    const pid = /grandchild:(\d+)/.exec(JSON.stringify(result))?.[1]
    if (pid) {
      strays.push(Number(pid))
    }

    expect(pid).toBeDefined()
    expect(JSON.stringify(result)).toContain('Precheck timed out after 10s.')
  },
  40_000
)
