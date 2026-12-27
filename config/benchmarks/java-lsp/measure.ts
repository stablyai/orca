import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { JavaOwner } from '../../../src/main/java-lsp/owner'

type Sample = { pid: number; rssMiB: number; cpuSeconds: number }
function monitor() {
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const child = spawn(python, ['config/benchmarks/java-lsp/sample.py', String(process.pid)], {
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    async read(): Promise<Sample[]> {
      child.stdin.write('sample\n')
      const line = await lines.next()
      if (line.done) {
        throw new Error('JVM sampler exited. Install psutil in the benchmark Python environment.')
      }
      return JSON.parse(line.value)
    },
    close() {
      child.stdin.end()
    }
  }
}
const round = (n: number) => Math.round(n * 100) / 100
const source = 'src/main/java/demo/Example.java'
const request = (root: string, type = 'String', prefix = 'toU') => {
  const line = `  void check(${type} value) { value.${prefix}`
  return {
    method: 'completion' as const,
    buffer: 'fixture',
    file: join(root, source),
    text: `package demo;\nclass Example {\n${line}\n  }\n}`,
    version: 1,
    position: { line: 2, character: line.length }
  }
}

function createWorktrees(dir: string, main: string) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', main, '-c', 'core.hooksPath=disabled-hooks', ...args], {
      stdio: 'pipe'
    })
  mkdirSync(join(main, 'src/main/java/demo'), { recursive: true })
  git('init', '-q')
  writeFileSync(
    join(main, 'pom.xml'),
    '<project><modelVersion>4.0.0</modelVersion><groupId>demo</groupId><artifactId>fixture</artifactId><version>1</version><properties><maven.compiler.release>25</maven.compiler.release></properties></project>'
  )
  writeFileSync(join(main, source), request(main).text)
  git('add', 'pom.xml', source)
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-qm',
    'fixture'
  )
  const trees = Array.from({ length: 10 }, (_, i) => join(i === 9 ? main : dir, `linked-${i}`))
  for (const tree of trees) {
    git('worktree', 'add', '-q', '--detach', tree, 'HEAD')
  }
  return trees
}

async function measure() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-java-benchmark-')))
  const main = join(dir, 'Java fixture Ω')
  const observer = monitor()
  const idleMs = 12000
  let receivedDiagnostics = false
  let cached = false
  let replayed = false
  let released = false
  const owner = new JavaOwner(
    '',
    join(dir, 'indexes'),
    (event) => {
      if ('released' in event) {
        released = true
      }
      if ('diagnostics' in event && event.diagnostics.some((d) => d.severity === 1)) {
        receivedDiagnostics = true
        if (event.buffer === 'fixture' && event.version === 2) {
          cached = true
        }
        if (event.buffer === 'fixture' && event.version === 3) {
          replayed = true
        }
      }
    },
    idleMs
  )
  let peak = 0
  let maxProcesses = 0
  let samples = 0
  const sample = async () => {
    const rows = await observer.read()
    samples++
    maxProcesses = Math.max(maxProcesses, rows.length)
    for (const row of rows) {
      peak = Math.max(peak, row.rssMiB)
    }
    return rows
  }
  let sampling = Promise.resolve()
  let failure: unknown
  const timer = setInterval(() => {
    sampling = sampling
      .then(async () => {
        await sample()
      })
      .catch((error) => {
        failure = error
        clearInterval(timer)
      })
  }, 250)
  try {
    const trees = createWorktrees(dir, main)
    assert.deepEqual(await owner.run(request(main)), {})
    assert.equal((await sample()).length, 0)
    await owner.select(main)
    for (const tree of trees) {
      assert.deepEqual(await owner.run(request(tree)), {})
    }
    assert.equal((await sample()).length, 0)
    const first = performance.now()
    async function complete(root: string, type: string, prefix: string, expected: string) {
      const start = performance.now()
      const result = await owner.run(request(root, type, prefix))
      const duration = performance.now() - start
      assert(
        result.completions?.some((c) => c.label.startsWith(expected)),
        `Missing ${expected}`
      )
      return duration
    }
    await complete(main, 'String', 'toU', 'toUpperCase(')
    const coldMs = performance.now() - first
    const times = []
    for (let i = 0; i < 30; i++) {
      times.push(await complete(main, 'String', 'toU', 'toUpperCase('))
    }
    const base = request(main)
    const hover = await owner.run({
      ...base,
      method: 'hover',
      // Inspect the local parameter type without requesting external JDK documentation.
      position: { line: 2, character: base.text.split('\n')[2].indexOf('value') }
    })
    assert(JSON.stringify(hover.hover)?.includes('String'), 'Missing String hover')
    const line = '  void check(String value) { ArrayLis'
    const imports = await owner.run({
      ...base,
      version: 2,
      position: { line: 2, character: line.length },
      text: base.text.replace('value.toU', 'ArrayLis')
    })
    assert(
      imports.completions?.some((c) =>
        c.additionalTextEdits?.some((e) => e.newText.includes('import java.util.ArrayList;'))
      ),
      'Missing import edit'
    )
    const other = { ...request(main, 'StringBuilder', 'app'), buffer: 'second-window', version: 2 }
    assert.equal((await owner.run(other)).busy, true)
    await owner.run({ ...other, method: 'close' })
    assert.equal(released, false)
    const deadline = performance.now() + 8000
    while (!cached && performance.now() < deadline) {
      await wait(50)
    }
    await owner.run({
      ...base,
      method: 'sync',
      version: 3,
      text: base.text.replace('value.toU', 'ArrayLis')
    })
    assert(replayed, 'Expected cached diagnostics for the new revision')
    await owner.run({ ...base, method: 'close' })
    assert(released, 'Owner did not release the document')
    const transferred = await owner.run(other)
    assert(
      transferred.completions?.some((c) => c.label.startsWith('append(')),
      'Second window could not acquire released file'
    )
    const [before] = await sample()
    const switched = owner.select(trees[0])
    writeFileSync(join(trees[0], source), request(trees[0], 'StringBuilder', 'app').text)
    await Promise.all([switched, complete(trees[0], 'StringBuilder', 'app', 'append(')])
    const [after] = await sample()
    assert.notEqual(before.pid, after.pid)
    assert.deepEqual(await owner.run(request(main)), {})
    const last = performance.now()
    await wait(4000)
    const [start] = await sample()
    const t = performance.now()
    await wait(6000)
    const [end] = await sample()
    assert.equal(start.pid, end.pid)
    const cpuPercent = (100000 * (end.cpuSeconds - start.cpuSeconds)) / (performance.now() - t)
    while ((await sample()).length && performance.now() - last < idleMs + 6000) {
      await wait(150)
    }
    assert.equal((await sample()).length, 0)
    const reapMs = performance.now() - last
    await complete(trees[0], 'StringBuilder', 'app', 'append(')
    await owner.select('')
    assert.equal((await sample()).length, 0)
    if (failure) {
      throw failure
    }
    assert(receivedDiagnostics, 'Missing diagnostics')
    assert.equal(maxProcesses, 1)
    const sorted = [...times].sort((a, b) => a - b)
    console.log(
      JSON.stringify(
        {
          platform: process.platform,
          arch: process.arch,
          node: process.version,
          receivedDiagnostics,
          diagnosticsReplayed: replayed,
          ownershipTransferred: released,
          hoverVerified: true,
          autoImportVerified: true,
          linkedTreesDenied: trees.length,
          nestedTreesDenied: 1,
          childrenBeforeFirstAuthorizedRequest: 0,
          maxSampledChildren: maxProcesses,
          samples,
          firstCompletionMs: round(coldMs),
          warmMs: times.map(round),
          medianMs: round((sorted[14] + sorted[15]) / 2),
          p95Ms: round(sorted[28]),
          maxSampledRssMiB: round(peak),
          quietCpuPercentOneCore: round(cpuPercent),
          quietRssMiB: round(end.rssMiB),
          samePathDifferentJvm: true,
          idleMs,
          observedExitMs: round(reapMs),
          childrenAfterIdle: 0,
          restartAndDisable: true
        },
        null,
        2
      )
    )
  } finally {
    clearInterval(timer)
    await sampling
    observer.close()
    await owner.select('')
    rmSync(dir, { recursive: true, force: true })
  }
}
void measure().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
