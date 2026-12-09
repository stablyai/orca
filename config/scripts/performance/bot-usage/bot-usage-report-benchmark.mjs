import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { packagedNodeRuntimePath } from '../../orcad-distribution/prebuilds/build-orcad-node.mjs'
import { currentTarget } from '../../orcad-distribution/prebuilds/server-build-target.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const artifacts = join(root, 'out/bot-usage/evaluation')
const entry = join(root, 'out/orcad/bot-usage-measure-entry.js')
mkdirSync(artifacts, { recursive: true })
await build({
  entryPoints: [join(import.meta.dirname, 'bot-usage-report-measurement.ts')],
  bundle: true,
  platform: 'node',
  packages: 'external',
  format: 'cjs',
  outfile: entry
})
const node = packagedNodeRuntimePath(join(root, 'out/orcad'), currentTarget())
const measurements = []
const fixtures = []
function run(...args) {
  const result = spawnSync(node, ['--expose-gc', entry, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 900_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' }
  })
  if (result.error || result.status !== 0) {
    throw result.error ?? new Error(result.stderr || `Measurement failed: ${args.join(' ')}`)
  }
  if (!result.stdout.trim()) {
    throw new Error('Measurement exited without a result')
  }
  return result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}
for (const scenario of ['representative', 'extreme', 'extreme-varied']) {
  fixtures.push(...run('generate', scenario, 'compact'))
  for (const variant of ['main', 'initial', 'compact']) {
    for (let trial = 0; trial < 3; trial++) {
      for (const mode of ['load', 'persist', 'transfer']) {
        measurements.push(...run(mode, scenario, variant))
      }
    }
    console.log(`${scenario} / ${variant}: passed`)
  }
}
writeFileSync(join(artifacts, 'fixtures.json'), JSON.stringify(fixtures, null, 2))
writeFileSync(join(artifacts, 'measurements.json'), JSON.stringify(measurements, null, 2))
console.log(`Results: ${artifacts}`)
