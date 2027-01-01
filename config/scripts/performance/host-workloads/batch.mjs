import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { runTool, withHost } from './runner.mjs'

const [mode, file] = process.argv.slice(2)
if (
  !['fifo', 'adaptive', 'off'].includes(mode) ||
  !file ||
  process.env.ORCA_BACKGROUND_LAUNCH !== '1'
) {
  throw new Error(
    'Set ORCA_BACKGROUND_LAUNCH=1 and run node batch.mjs <fifo|adaptive|off> <trusted-jobs.json>'
  )
}
const jobs = JSON.parse(await readFile(file, 'utf8'))
if (!Array.isArray(jobs) || !jobs.length || jobs.length > 256) {
  throw new Error('Expected 1 to 256 jobs')
}
const ids = new Set()
for (const { id, bot, kind, argv, cwd, foreground } of jobs) {
  if (
    typeof id !== 'string' ||
    typeof bot !== 'string' ||
    !id ||
    !bot ||
    ids.has(id) ||
    (cwd !== undefined && typeof cwd !== 'string') ||
    (foreground !== undefined && typeof foreground !== 'boolean') ||
    !['read', 'write', 'model', 'light', 'build', 'test', 'pack'].includes(kind) ||
    !Array.isArray(argv) ||
    !argv[0] ||
    !argv.every((a) => typeof a === 'string')
  ) {
    throw new Error('Invalid job')
  }
  ids.add(id)
}
if (
  mode === 'off' &&
  jobs.filter((job) => ['build', 'test', 'pack'].includes(job.kind)).length > 1
) {
  throw new Error('Run only one heavy job at a time with scheduling disabled')
}
const start = performance.now()
await withHost(
  mode,
  async (submit) => {
    await Promise.all(
      jobs.map((job) =>
        submit(job, async (width, signal) => {
          const begin = performance.now()
          const stdout = await runTool(job.argv[0], job.argv.slice(1), {
            width,
            signal,
            cwd: resolve(job.cwd ?? '.')
          })
          console.log(
            JSON.stringify({
              id: job.id,
              bot: job.bot,
              wait: begin - start,
              width,
              ms: performance.now() - begin,
              stdout
            })
          )
        })
      )
    )
  },
  (s) => console.error(JSON.stringify(s))
)
