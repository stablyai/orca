import assert from 'node:assert/strict'
import { Session } from 'node:inspector/promises'
import { performance } from 'node:perf_hooks'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { prepareBenchmark, hash } from './check-job-log-byte-cap-benchmark.mjs'
import { workload } from './check-job-log-performance-cases.mjs'

export const PROFILE_NAMES = [
  'isUtf8ByteLengthWithinLimit',
  'hasErrorMarker',
  'matches',
  'matchesErrorMarker',
  'stripAnsiEscapeSequences',
  'stripControlStrings',
  'appendSpan',
  'ownRetainedString',
  'copyUtf16SuffixToOwnedString'
]

export function attributeComponentProfileTimings(profile, names = PROFILE_NAMES) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
  const parents = new Map(
    profile.nodes.flatMap((node) => (node.children ?? []).map((id) => [id, node.id]))
  )
  const timings = Object.fromEntries(names.map((fn) => [fn, { selfMs: 0, inclusiveMs: 0 }]))
  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  // Skip timeDeltas[0] (Profiler.start lead-in before samples[0]); attribute deltas[i] to samples[i - 1].
  for (let sample = 1; sample < samples.length; sample++) {
    let id = samples[sample - 1]
    const duration = Math.max(0, deltas[sample] ?? 0) / 1000
    const fn = nodes.get(id)?.callFrame.functionName
    if (timings[fn]) {
      timings[fn].selfMs += duration
    }
    const seen = new Set()
    while (id !== undefined) {
      seen.add(nodes.get(id)?.callFrame.functionName)
      id = parents.get(id)
    }
    for (const seenFn of seen) {
      if (timings[seenFn]) {
        timings[seenFn].inclusiveMs += duration
      }
    }
  }
  return timings
}

async function runCli() {
  assert(!process.versions.bun && typeof globalThis.gc === 'function')
  const context = await prepareBenchmark(process.cwd(), { profile: true })
  const records = []
  async function measure(name, operation, calls, input) {
    for (let warmup = 0; warmup < 3; warmup++) {
      operation()
    }
    globalThis.gc()
    const session = new Session()
    session.connect()
    try {
      await session.post('Profiler.enable')
      await session.post('Profiler.setSamplingInterval', { interval: 100 })
      await session.post('Profiler.start')
      const cpuBefore = process.cpuUsage()
      const started = performance.now()
      for (let call = 0; call < calls; call++) {
        operation()
      }
      const wallMs = performance.now() - started
      const cpu = process.cpuUsage(cpuBefore)
      const { profile } = await session.post('Profiler.stop')
      const timings = attributeComponentProfileTimings(profile, PROFILE_NAMES)
      records.push({
        name,
        calls,
        wallMs,
        cpuMs: (cpu.user + cpu.system) / 1000,
        inputBytes: Buffer.byteLength(input),
        codeUnits: input.length,
        inputHash: hash(input),
        timings
      })
    } finally {
      session.disconnect()
    }
  }
  try {
    const module = await import(pathToFileURL(context.bundles.proposed.filename).href)
    const line = workload({
      mode: 'cpu',
      family: 'short-lines',
      bytes: 8 * 1024 * 1024
    }).text.split('\n')[0]
    const count = 100000
    await measure(
      'bounded-byte-fit',
      () => module.isUtf8ByteLengthWithinLimit(line, 16384),
      count,
      line
    )
    await measure('candidate-stripper', () => module.stripAnsiEscapeSequences(line), count, line)
    const plain = module.stripAnsiEscapeSequences(line)
    await measure(
      'candidate-control-cleanup',
      () => plain.replace(module.TERMINAL_CONTROL_CHARACTER_PATTERN, ''),
      count,
      plain
    )
    await measure('candidate-total', () => module.hasErrorMarker(line), count, line)
    for (const bytes of [8 * 1024 * 1024, 63 * 1024 * 1024]) {
      let input = workload({ mode: 'cpu', family: 'short-lines', bytes }).text
      await measure(
        `extraction-short-lines-${bytes}`,
        () => module.sliceCheckLogTail(input),
        3,
        input
      )
      input = ''
    }
    for (const family of ['dense-osc', 'dense-string', 'sparse', 'mixed']) {
      let input = workload({
        mode: 'direct',
        family,
        width: family === 'mixed' ? 0 : 7,
        bytes: 8 * 1024 * 1024,
        variant: 'unfinished'
      }).text
      await measure(`collector-${family}`, () => module.stripAnsiEscapeSequences(input), 3, input)
      input = ''
    }
    if (process.env.ORCA_CHECK_LOG_CAPTURE) {
      let input = await readFile(process.env.ORCA_CHECK_LOG_CAPTURE, 'utf8')
      await measure('extraction-actual', () => module.sliceCheckLogTail(input), 15, input)
      input = ''
    }
    const report = {
      identity: context.identity,
      profilerScriptHash: hash(await readFile(new URL(import.meta.url))),
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      purpose: 'Targeted sampled diagnosis; instrumentation timings are not acceptance medians',
      records
    }
    assert(process.env.ORCA_CHECK_LOG_PROFILE_REPORT)
    await writeFile(process.env.ORCA_CHECK_LOG_PROFILE_REPORT, JSON.stringify(report, null, 2))
    console.log(
      JSON.stringify(
        records.map(({ name, wallMs, cpuMs, timings }) => ({ name, wallMs, cpuMs, timings }))
      )
    )
  } finally {
    await context.cleanup()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli()
}
