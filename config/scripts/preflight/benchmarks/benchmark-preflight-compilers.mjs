import { readPinnedBunVersion } from '../../tool-invocation/pinned-bun-executable.mjs'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { measurePreflightCommand } from './preflight-benchmark-command.mjs'
import { buildCounterbalancedSchedule } from '../../performance/measurement/counterbalanced-benchmark-schedule.mjs'
import { summarizeBenchmarkSamples } from '../../performance/measurement/benchmark-sample-summary.mjs'
import {
  TYPECHECK_PROJECTS,
  admissibleHeapGib,
  planTypecheckBatches,
  resolveProjectCompiler
} from '../../typecheck/project-execution/run-typecheck-projects-in-parallel.mjs'

const [mode, ...extra] = process.argv.slice(2)
if (
  extra.length ||
  ![undefined, '--parity-only', '--parity-only=node', '--parity-only=remaining'].includes(mode)
) {
  throw new Error('Use --parity-only[=node|remaining] or no arguments')
}
const parityOnly = mode !== undefined
const group = mode?.split('=')[1]
const nodeProject = 'config/tsconfig.node.json'
// The native Node probe alone fills a Windows runner. Keep both compilers together per project.
const parityProjects = TYPECHECK_PROJECTS.filter(
  ({ config }) => !group || group === (config === nodeProject ? 'node' : 'remaining')
)
if (!parityProjects.length) {
  throw new Error(`No typecheck projects selected for ${mode}`)
}
const root = fileURLToPath(new URL('../../../..', import.meta.url))
const output = path.join(root, '.build/preflight-benchmark')
const reportName = parityOnly ? 'compiler-parity' : 'compilers'
mkdirSync(output, { recursive: true })
const bun = process.env.ORCA_BENCHMARK_BUN ?? 'bun'
const env = { ...process.env, ORCA_BACKGROUND_LAUNCH: '1', GOMAXPROCS: '4' }
const report = {
  sourceSha: process.env.GITHUB_SHA ?? null,
  host: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    memoryBytes: totalmem(),
    cores: availableParallelism()
  },
  method: parityOnly
    ? 'Diagnostic probes and normalized file-list parity for the selected projects.'
    : 'Four counterbalanced pairs per comparison. Cold removes build state, not filesystem caches. Warm immediately follows its cold run. Same commit and project registry for every arm.',
  parityProjects: parityProjects.map(({ config }) => config),
  measurements: [],
  comparisons: {},
  parity: []
}
const save = () =>
  writeFileSync(path.join(output, `${reportName}.json`), `${JSON.stringify(report, null, 2)}\n`)
const command = (program, args, label, windowsTimeoutMs = 15 * 60_000) =>
  measurePreflightCommand({
    program,
    args,
    label,
    root,
    output,
    env,
    ...(process.platform === 'win32' ? { timeoutMs: windowsTimeoutMs } : {})
  })
const version = await command(bun, ['--version'], 'bun-version')
if (version.code !== 0 || version.stdout.trim() !== readPinnedBunVersion(root)) {
  throw new Error(`Pin Bun ${readPinnedBunVersion(root)} for this comparison`)
}
report.host.bun = version.stdout.trim()
report.host.typescript = JSON.parse(
  readFileSync(path.join(root, 'node_modules/typescript/package.json'))
).version
const nativeBatches = planTypecheckBatches(TYPECHECK_PROJECTS, {
  budgetGib: Math.min(12, admissibleHeapGib(totalmem())),
  parallelism: Math.min(4, availableParallelism())
})
function invocation(config, arm, extra = []) {
  return arm === 'native'
    ? [
        process.execPath,
        [
          resolveProjectCompiler(config, root),
          '--noEmit',
          '-p',
          config,
          '--pretty',
          'false',
          ...extra
        ]
      ]
    : [
        bun,
        [
          'check',
          '-p',
          config,
          '--threads',
          arm === 'bun-pair' ? '2' : '4',
          '--no-pretty',
          '--all',
          ...extra
        ]
      ]
}
async function suite(arm, state, pair, comparison) {
  const batches =
    arm === 'native'
      ? nativeBatches
      : arm === 'bun-pair'
        ? [TYPECHECK_PROJECTS.slice(0, 2), TYPECHECK_PROJECTS.slice(2)]
        : TYPECHECK_PROJECTS.map((project) => [project])
  const start = performance.now()
  const projects = []
  for (const batch of batches) {
    projects.push(
      ...(await Promise.all(
        batch.map(async ({ config }) => {
          const [program, args] = invocation(config, arm)
          return {
            config,
            ...(await command(
              program,
              args,
              `${comparison}-${pair}-${arm}-${state}-${path.basename(config)}`
            ))
          }
        })
      ))
    )
  }
  const measurement = {
    comparison,
    pair,
    arm,
    state,
    durationMs: performance.now() - start,
    projects
  }
  report.measurements.push(measurement)
  save()
  console.log(
    JSON.stringify({
      comparison,
      pair,
      arm,
      state,
      durationMs: measurement.durationMs,
      codes: projects.map((project) => project.code),
      peakRssKiB: projects.map((project) => project.peakRssKiB)
    })
  )
  if (projects.some((project) => project.code !== 0 || project.timedOut || project.signal)) {
    throw new Error(`Compiler failed: ${JSON.stringify(projects)}`)
  }
}
function clearBuildState() {
  for (const { config } of TYPECHECK_PROJECTS) {
    rmSync(path.join(root, config.replace(/\.json$/, '.tsbuildinfo')), { force: true })
  }
}
if (!parityOnly) {
  for (const [comparison, first, second] of [
    ['native-vs-bun', 'native', 'bun'],
    ['bun-serial-vs-pair', 'bun', 'bun-pair']
  ]) {
    for (const [pair, arms] of buildCounterbalancedSchedule(4, first, second).entries()) {
      for (const arm of arms) {
        clearBuildState()
        await suite(arm, arm === 'native' ? 'cold' : 'full', pair, comparison)
        if (arm === 'native') {
          await suite(arm, 'warm', pair, comparison)
        }
      }
    }
    report.comparisons[comparison] = {}
    for (const arm of [first, second]) {
      for (const state of arm === 'native' ? ['cold', 'warm'] : ['full']) {
        const samples = report.measurements.filter(
          (sample) =>
            sample.comparison === comparison && sample.arm === arm && sample.state === state
        )
        report.comparisons[comparison][`${arm}-${state}`] = summarizeBenchmarkSamples(
          samples.map((sample) => sample.durationMs)
        )
      }
    }
    save()
  }
}
const probeRoots = new Map([
  [nodeProject, 'src/main'],
  ['config/tsconfig.tc.web.json', 'src/renderer/src'],
  ['config/tsconfig.cli.json', 'src/cli'],
  ['config/tsconfig.tc.bot-evals.json', 'src/cli/bot-orchestration-eval'],
  ['src/packages/process-host/tsconfig.test.json', 'src/packages/process-host/src']
])
for (const { config } of parityProjects) {
  const probeRoot = probeRoots.get(config)
  if (!probeRoot) {
    throw new Error(`Register an included probe directory for ${config}`)
  }
  const directory = mkdtempSync(path.join(root, probeRoot, 'preflight-benchmark-probe-'))
  const probe = path.join(directory, 'preflight-typecheck-benchmark-probe.ts')
  try {
    writeFileSync(
      probe,
      [
        'export const preflightBenchmarkValue: number = "typecheck must reject this"',
        'export function preflightBenchmarkReturn(value: number): string { return value }',
        'export const preflightBenchmarkNull: string = null',
        'export function preflightBenchmarkImplicit(value) { return value }'
      ].join('\n'),
      { flag: 'wx' }
    )
    for (const arm of ['native', 'bun']) {
      // Each tsgo checker retains its own types. Even one can page on a 16 GiB Windows runner.
      const nativeNode = arm === 'native' && config === nodeProject
      const [program, args] = invocation(config, arm, nativeNode ? ['--checkers', '1'] : [])
      const result = await command(
        program,
        args,
        `probe-${path.basename(config)}-${arm}`,
        nativeNode ? 30 * 60_000 : undefined
      )
      report.parity.push({ config, arm, ...result })
      save()
      if (result.timedOut) {
        throw new Error(
          `Compiler probe timed out after ${Math.round(result.durationMs)} ms: ${arm} ${config}`
        )
      }
      if (
        result.code !== 1 ||
        (`${result.stdout}${result.stderr}`.match(/: error TS2322:/g) ?? []).length !== 3
      ) {
        throw new Error(`Missing expected diagnostic: ${arm} ${config}`)
      }
    }
    const errors = report.parity
      .filter((sample) => sample.config === config && sample.code === 1)
      .map((sample) =>
        `${sample.stdout}${sample.stderr}`
          .split(/\r?\n/)
          .filter((line) => line.includes(': error TS'))
      )
    if (JSON.stringify(errors[0]) !== JSON.stringify(errors[1])) {
      throw new Error(`Compiler diagnostics differ: ${config}`)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  const fileResults = await Promise.all(
    ['native', 'bun'].map(async (arm) => {
      const [program, args] = invocation(config, arm, ['--listFilesOnly'])
      const result = await command(program, args, `files-${path.basename(config)}-${arm}`)
      if (result.code !== 0) {
        throw new Error(`Could not enumerate ${arm} ${config}: ${result.stderr}`)
      }
      const rawLines = result.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => path.isAbsolute(line) || line.startsWith('bundled:///libs/'))
      const isStdlib = (line) =>
        line.startsWith('bundled:///libs/') ||
        /\/(?:@typescript\/typescript-[^/]+|typescript)\/lib\/lib\.[^/]+\.d\.ts$/.test(
          line.replaceAll('\\', '/')
        )
      // Bun embeds its own TypeScript stdlib (e.g. ES2026 lib splits in Bun 1.5); assert both load stdlib and compare every project/dependency file strictly.
      const stdlibCount = rawLines.filter(isStdlib).length
      if (stdlibCount === 0) {
        throw new Error(`No TypeScript standard library files selected: ${arm} ${config}`)
      }
      return {
        config,
        arm,
        stdlibCount,
        files: rawLines
          .filter((line) => !isStdlib(line))
          .map((line) => path.normalize(line))
          .sort()
      }
    })
  )
  report.parity.push(...fileResults)
  const [nativeFiles, bunFiles] = report.parity
    .filter((sample) => sample.config === config && sample.files)
    .map((sample) => sample.files)
  save()
  if (JSON.stringify(nativeFiles) !== JSON.stringify(bunFiles)) {
    throw new Error(`Compiler file selection differs: ${config}`)
  }
  save()
}
const summary = `Compiler comparison on ${process.platform}/${process.arch}, ${report.host.cores} cores\n\n${report.parityProjects.join(', ')}\n\n\`\`\`json\n${JSON.stringify(report.comparisons, null, 2)}\n\`\`\`\n\nThe selected file lists match after normalizing embedded standard-library names. Both compilers report identical diagnostics for assignment, return-type, strict-null and implicit-any probes under each project's existing settings.\n`
writeFileSync(path.join(output, `${reportName}.md`), summary)
if (process.env.GITHUB_STEP_SUMMARY) {
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, summary, { flag: 'a' })
}
