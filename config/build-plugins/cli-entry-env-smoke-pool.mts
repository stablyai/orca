import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mapWithConcurrencyUntilFailure } from '../../src/shared/concurrency/map-with-concurrency.ts'
import type { CliSmokeRequest } from './plain-node-entry-smoke-guard.ts'
import { runNodeSmokeProcess } from './plain-node-smoke-process.ts'

const {
  outputDir,
  entryNames,
  invocationNames,
  fixtures,
  keys,
  timings,
  concurrency,
  script
}: CliSmokeRequest = JSON.parse(process.argv[2])

const baseEnv = { ...process.env }
const invocationFile = fileURLToPath(new URL('./cli-entry-env-invocations.mts', import.meta.url))
const cases = [
  ...entryNames.map((name) => ({ name, invocations: undefined })),
  ...invocationNames.map((name) => ({ name, invocations: invocationFile }))
]
const probes = Object.entries(fixtures).flatMap(([fixture, expected]) =>
  cases.map((item) => ({ ...item, fixture, expected }))
)
const dir = await mkdtemp(join(tmpdir(), 'orca-cli-env-'))
let imports = 0
let invocationsRun = 0
try {
  await mapWithConcurrencyUntilFailure(
    probes,
    concurrency,
    async ({ name, fixture, expected, invocations }) => {
      const file = resolve(outputDir, `${name}.js`)
      const completion = `CLI_ENV_OK ${randomUUID()}`
      const payload = JSON.stringify({ file, name, keys, expected, completion, invocations, dir })
      // All probes are read-only and forbidden from launching children.
      const args = ['--permission', '--allow-fs-read=*', '-e', script, payload]
      const result = await runNodeSmokeProcess(args, timings, { ...baseEnv, ...expected })
      const label = `[plain-node-entry-guard] ${name}.js (${fixture}, ${invocations ? 'invoke' : 'import'}) under plain Node`
      if (result.error) {
        throw new Error(`${label} could not start: ${result.error.message}`)
      }
      if (result.timedOut) {
        throw new Error(`${label} did not exit within ${timings.timeoutMs}ms.`)
      }
      if (result.signal) {
        throw new Error(`${label} was killed by ${result.signal}.`)
      }
      if (result.status !== 0 || !result.stdout.includes(`\n${completion}\n`)) {
        throw new Error(
          `${label} failed to complete the environment check (exit ${result.status}).\n${result.stderr}`
        )
      }
      if (invocations) {
        invocationsRun++
      } else {
        imports++
      }
    }
  )
} finally {
  await rm(dir, { recursive: true, force: true })
}
console.log(`CLI_PROBES_COMPLETE ${imports} imports, ${invocationsRun} invocations`)
