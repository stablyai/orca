import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '../../src/shared/concurrency/map-with-concurrency.ts'
import type { CliSmokeRequest } from './plain-node-entry-smoke-guard.ts'
import { runNodeSmokeProcess } from './plain-node-smoke-process.ts'

const { outputDir, entryNames, fixtures, keys, timings, concurrency, script }: CliSmokeRequest =
  JSON.parse(process.argv[2])

const baseEnv = { ...process.env }
const probes = Object.entries(fixtures).flatMap(([fixture, expected]) =>
  entryNames.map((name) => ({ name, fixture, expected }))
)
await mapWithConcurrencyUntilFailure(probes, concurrency, async ({ name, fixture, expected }) => {
  const file = resolve(outputDir, `${name}.js`)
  const completion = `CLI_ENV_OK ${randomUUID()}`
  const payload = JSON.stringify({ file, name, keys, expected, completion })
  // Import-only probes must not launch children that outlive the guard.
  const args = ['--permission', '--allow-fs-read=*', '-e', script, payload]
  const result = await runNodeSmokeProcess(args, timings, { ...baseEnv, ...expected })
  const label = `[plain-node-entry-guard] ${name}.js (${fixture}) under plain Node`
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
})
console.log('CLI_PROBES_COMPLETE')
