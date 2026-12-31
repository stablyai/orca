#!/usr/bin/env node
// Decides whether a server built with a newly recorded layout list may replace the one built with the
// committed list: same files apart from the program, and no more memory or page faults. Linux only.
//   node check-renewed-orcad.mjs --committed <orca-server-*.tar.gz> --renewed <orca-server-*.tar.gz>
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import {
  abortOnInterrupt,
  createPrivateEnv,
  exePath,
  killPrivateProcesses,
  privatePids,
  runStep,
  startPrivateServer
} from './orcad-private-server.mjs'

const BOOTS = 4
const CALLS = 5
const SETTLE_MS = 3_000
// Memory of one build varies by up to 2% between runs, page faults by 0.2%. Poor lists cost 15% or 6%.
const MEMORY_MARGIN = 1.05
const FAULTS_MARGIN = 1.02
const COMMANDS = [
  ['status'],
  ['repo', 'list'],
  ['host', 'list'],
  ['mcp', 'list'],
  ['environment', 'list']
]
const PROGRAM_FILES = new Set(['orcad/orcad', 'orcad/.version', 'orcad/.build-hash'])

const argument = (name) => {
  const index = process.argv.indexOf(name)
  if (index === -1 || !process.argv[index + 1]) {
    throw new Error(`${name} is required`)
  }
  return resolve(process.argv[index + 1])
}

const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b)
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2
}

function fileDigests(install) {
  const digests = new Map()
  for (const entry of readdirSync(install, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) {
      continue
    }
    const path = join(entry.parentPath, entry.name)
    const name = relative(install, path)
    let content = readFileSync(path)
    if (name === 'VERSION') {
      content = content.toString('utf8').replace(/^orcad .*$/m, '')
    }
    digests.set(name, createHash('sha256').update(content).digest('hex'))
  }
  return digests
}

function assertOnlyProgramDiffers(committed, renewed) {
  const before = fileDigests(committed)
  const after = fileDigests(renewed)
  const different = [...new Set([...before.keys(), ...after.keys()])].filter(
    (name) => before.get(name) !== after.get(name) && !PROGRAM_FILES.has(name)
  )
  if (different.length > 0) {
    throw new Error(`the renewed server also differs in: ${different.join(', ')}`)
  }
}

/** Faults of all finished child processes so far (`cminflt`). */
function childPageFaults() {
  const stat = readFileSync('/proc/self/stat', 'utf8')
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[8])
}

function sharedOutMemoryKb(workDir, slot) {
  const sizes = privatePids(workDir)
    .filter((pid) => exePath(pid)?.startsWith(`${slot}/`))
    .map((pid) =>
      Number(/^Pss:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1])
    )
  if (sizes.length < 3) {
    throw new Error(`expected a server, a daemon and a terminal host, found ${sizes.length}`)
  }
  return sizes.reduce((sum, size) => sum + size, 0)
}

async function measureBoot(install, workRoot, signal) {
  const slot = join(install, 'orcad')
  const program = join(slot, 'orcad')
  // How a file's cached pages lie together depends on how it was written, which skews both numbers.
  execFileSync('sync', [program])
  execFileSync('dd', [`if=${program}`, 'iflag=nocache', 'count=0', 'status=none'])
  const workDir = mkdtempSync(join(workRoot, 'boot-'))
  const env = createPrivateEnv(workDir)
  try {
    await startPrivateServer({ program, cwd: workDir, env, signal })
    await delay(SETTLE_MS, undefined, { signal })
    const memoryKb = sharedOutMemoryKb(workDir, slot)
    let faults = 0
    for (const command of COMMANDS) {
      const calls = []
      for (let call = 0; call < CALLS; call++) {
        const before = childPageFaults()
        await runStep(program, ['--orca-internal-child', 'cli', ...command, '--json'], {
          cwd: workDir,
          env,
          signal
        })
        calls.push(childPageFaults() - before)
      }
      faults += median(calls)
    }
    return { memoryKb, faults }
  } finally {
    await killPrivateProcesses(workDir)
  }
}

const archives = { committed: argument('--committed'), renewed: argument('--renewed') }
const signal = abortOnInterrupt('check-renewed-orcad')
const workRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orcad-renewed-')))
try {
  const installs = {}
  for (const [name, archive] of Object.entries(archives)) {
    installs[name] = join(workRoot, name)
    mkdirSync(installs[name])
    const unpacked = spawnSync(
      'tar',
      ['-xzf', archive, '-C', installs[name], '--strip-components=1'],
      { encoding: 'utf8' }
    )
    if (unpacked.status !== 0) {
      throw new Error(`could not unpack ${basename(archive)}: ${unpacked.stderr}`)
    }
  }
  assertOnlyProgramDiffers(installs.committed, installs.renewed)
  const boots = { committed: [], renewed: [] }
  for (let boot = 0; boot < BOOTS; boot++) {
    const order = boot % 2 === 0 ? ['committed', 'renewed'] : ['renewed', 'committed']
    for (const name of order) {
      boots[name].push(await measureBoot(installs[name], workRoot, signal))
    }
  }
  const worse = []
  for (const [key, label, margin] of [
    ['memoryKb', 'total memory after boot, KB', MEMORY_MARGIN],
    ['faults', 'page faults of quick commands', FAULTS_MARGIN]
  ]) {
    const committed = median(boots.committed.map((boot) => boot[key]))
    const renewed = median(boots.renewed.map((boot) => boot[key]))
    const change = ((renewed / committed - 1) * 100).toFixed(1)
    console.log(`${label}: committed list ${committed}, renewed ${renewed} (${change}%)`)
    if (!(committed > 0 && renewed <= committed * margin)) {
      worse.push(label)
    }
  }
  if (worse.length > 0) {
    throw new Error(`the renewed list is worse in: ${worse.join(', ')}`)
  }
  console.log('PASS the renewed server may replace the one with the committed list')
} finally {
  rmSync(workRoot, { recursive: true, force: true })
}
