// One slice of `pnpm lint` for the premerge gate's parallel lint jobs (PREMERGE_PHASE=lint:<i>/<n>).
//   node config/scripts/cloud-integration/run-lint-shard.mjs <i> <n>
// Takes every n-th unit of run-lint.mjs's LINT_STEPS (slowest first, so the heavy steps land on different shards) and
// runs them the same way run-lint.mjs does: the package script via pnpm, or oxlint directly. The n shards together run
// exactly the steps of `pnpm lint`. Steps run one at a time by default (2 cpu / 8 GB hosted runners); set
// PREMERGE_LINT_CONCURRENCY to run more.
// audit:code-quality:type-aware (`oxlint --type-aware ... src config tests`) alone went past 8 GB + 4 GB swap, so it runs
// as three oxlint calls with the same config over src/main, src/renderer and the rest: same files, same rules, but each
// call loads one TypeScript project instead of all of them.
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { LINT_STEPS } from '../preflight/changed-checks/run-lint.mjs'
import { resolveOxlintInvocation } from '../tool-invocation/oxlint-cli-invocation.mjs'
import { resolvePnpmCliInvocation } from '../tool-invocation/pnpm-cli-invocation.mjs'

const root = path.resolve(import.meta.dirname, '../../..')
const [index, count] = process.argv.slice(2).map(Number)
if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 1 || index > count) {
  console.error('usage: run-lint-shard.mjs <i> <n>  (1 <= i <= n)')
  process.exit(2)
}
const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
const pnpm = resolvePnpmCliInvocation()
const TYPE_AWARE = 'audit:code-quality:type-aware'
const TYPE_AWARE_PREFIX = 'oxlint --type-aware --config config/oxlint-code-quality-type-aware.json '
const TYPE_AWARE_SUFFIX = ' --deny-warnings'
function typeAwareParts() {
  const script = scripts[TYPE_AWARE]
  const pathsPart = script.startsWith(TYPE_AWARE_PREFIX) && script.endsWith(TYPE_AWARE_SUFFIX)
    ? script.slice(TYPE_AWARE_PREFIX.length, -TYPE_AWARE_SUFFIX.length).trim().split(/\s+/)
    : null
  // Only split the exact command this was written for; anything else runs unsplit.
  if (!pathsPart || pathsPart.join(' ') !== 'src config tests') {
    return null
  }
  const { command, prefixArgs } = resolveOxlintInvocation(root)
  const flags = ['--type-aware', '--config', 'config/oxlint-code-quality-type-aware.json']
  const rest = readdirSync(path.join(root, 'src'))
    .filter((entry) => entry !== 'main' && entry !== 'renderer')
    .map((entry) => `src/${entry}`)
  return [['src/main'], ['src/renderer'], [...rest, 'config', 'tests']].map((paths, part) => ({
    name: `${TYPE_AWARE} (${part + 1}/3: ${paths.length > 2 ? 'rest' : paths.join(' ')})`,
    program: command,
    args: [...prefixArgs, ...flags, ...paths, '--deny-warnings']
  }))
}
// The type-aware parts count as separate units, so they land on different shards.
const units = LINT_STEPS.flatMap((name) => {
  if (name === TYPE_AWARE) {
    const parts = typeAwareParts()
    if (parts) {
      return parts
    }
  }
  if (name === 'oxlint') {
    const { command, prefixArgs } = resolveOxlintInvocation(root)
    return [{ name, program: command, args: prefixArgs }]
  }
  if (!scripts[name]) {
    throw new Error(`Lint step ${name} has no package.json script.`)
  }
  return [{ name, program: pnpm.command, args: [...pnpm.prefixArgs, 'run', name] }]
})
const steps = units.filter((_, position) => position % count === index - 1)

function runStep({ name, program, args }) {
  const startedAt = performance.now()
  return new Promise((resolve) => {
    const child = spawn(program, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    const done = (ok, extra = '') =>
      resolve({ name, ok, output: output + extra, elapsed: `${((performance.now() - startedAt) / 1000).toFixed(1)}s` })
    child.on('error', (error) => done(false, String(error.message ?? error)))
    child.on('close', (code, signal) => done(code === 0 && !signal))
  })
}

const startedAt = performance.now()
const concurrency = Math.max(1, Number(process.env.PREMERGE_LINT_CONCURRENCY) || 1)
const results = []
let next = 0
await Promise.all(
  Array.from({ length: Math.min(concurrency, steps.length) }, async () => {
    while (next < steps.length) {
      const result = await runStep(steps[next++])
      console.log(`${result.ok ? '✓' : '✗'} ${result.name} (${result.elapsed})`)
      if (!result.ok) {
        console.error(result.output.trimEnd())
      }
      results.push(result)
    }
  })
)
const failed = results.filter((result) => !result.ok)
const elapsed = `${((performance.now() - startedAt) / 1000).toFixed(1)}s`
if (failed.length > 0) {
  console.error(
    `\n✗ lint shard ${index}/${count}: ${failed.length} of ${results.length} step(s) failed in ${elapsed}: ${failed.map((result) => result.name).join(', ')}`
  )
  process.exitCode = 1
} else {
  console.log(`✓ lint shard ${index}/${count}: ${results.length} step(s) passed in ${elapsed}.`)
}
