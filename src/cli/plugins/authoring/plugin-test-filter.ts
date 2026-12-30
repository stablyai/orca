import { readFile, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { RuntimeClientError } from '../../runtime/connection/types'

export function selectPluginTestFiles(
  dir: string,
  files: readonly string[],
  requested: readonly string[]
) {
  const wanted = new Set(
    requested.map((file) => relative(dir, resolve(dir, file)).split(sep).join('/'))
  )
  const selected = files.filter((file) => wanted.delete(file))
  if (wanted.size > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `No plugin test file matches --file ${[...wanted][0]}.`
    )
  }
  return selected
}

// node --test expands paths like [id].test.ts as globs. run({ files }) takes literal paths
// and exposes counts without having to parse human-readable output.
const NODE_FILTERED_RUNNER = `
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

const [report, pattern, ...files] = process.argv.slice(2)
const tests = run({
  files: files.map(file => resolve(file)),
  testNamePatterns: pattern ? [new RegExp(pattern)] : undefined
})
// The aggregate can include a synthetic pass for a file with no matches. Use per-file
// summaries where available and fall back to individual test events on older Node.
let summary
const legacy = { numPassedTests: 0, numTotalTests: 0 }
tests.on('test:summary', data => {
  if (data.success === false) process.exitCode = 1
  if (!data.file) return
  summary ??= { numPassedTests: 0, numTotalTests: 0 }
  summary.numPassedTests += data.counts.passed
  summary.numTotalTests += data.counts.tests
})
function countLegacyTest(data) {
  if (!data.file || data.file === process.argv[1] || data.details.type === 'suite') return
  if (!data.nesting && resolve(data.name) === resolve(data.file)) return
  legacy.numTotalTests++
  if (!data.skip && !data.todo) legacy.numPassedTests++
}
tests.on('test:pass', countLegacyTest)
tests.on('test:fail', data => {
  if (data.todo) countLegacyTest(data)
  else process.exitCode = 1
})
tests.pipe(new spec()).pipe(process.stdout)
await once(tests, 'end')
await writeFile(report, JSON.stringify(summary ?? legacy))
`

export async function nodeTestFilterArgs(report: string, namePattern?: string): Promise<string[]> {
  const runner = `${report}.mjs`
  await writeFile(runner, NODE_FILTERED_RUNNER)
  return [runner, report, namePattern ?? '']
}

export async function readPluginTestSummary(report: string) {
  try {
    const counts = JSON.parse(await readFile(report, 'utf8'))
    const selected: unknown = counts.numPassedTests
    const total: unknown = counts.numTotalTests
    if (typeof selected === 'number' && typeof total === 'number' && total >= selected) {
      return { selected, skipped: total - selected }
    }
  } catch {
    // Missing reports and invalid reports both leave a successful exit unverifiable.
  }
  throw new RuntimeClientError('plugin_tests_failed', 'Could not verify how many plugin tests ran.')
}
