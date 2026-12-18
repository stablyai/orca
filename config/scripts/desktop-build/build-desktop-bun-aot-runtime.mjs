#!/usr/bin/env node
// Compile the shared Desktop multi-dispatch `orca-runtime` Bun AOT binary covering:
// - `orca` CLI (default mode + `--orca-internal-child cli`)
// - `daemon-entry` & `daemon-relay-entry`
// - `session-scanner-service-entry`
// - `computer-sidecar`
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { gzipSync } from 'node:zlib'
import { verifyNativeBinaryFormat } from '../native-build/native-binary-format.mjs'

const ROOT = join(import.meta.dirname, '../../..')
const argv = process.argv.slice(2)

function argValue(flag) {
  const index = argv.indexOf(flag)
  return index !== -1 && index + 1 < argv.length ? argv[index + 1] : null
}

const bunExecutable = process.env.ORCAD_BUN_EXECUTABLE || 'bun'
const outDir = resolve(
  argValue('--out-dir') ?? argValue('--out') ?? join(ROOT, 'out', 'desktop-bun-aot')
)
const shouldSmoke = argv.includes('--smoke')
const disableTrim = argv.includes('--no-trim')
const keepFunctionSource = argv.includes('--keep-function-source')
const isReleaseAsset = argv.includes('--release-asset')
const exeSuffix = process.platform === 'win32' ? '.exe' : ''
const binaryFileName = isReleaseAsset
  ? `orca-runtime-${process.platform}-${process.arch}${exeSuffix}`
  : `orca-runtime${exeSuffix}`
const runtimeBinPath = join(outDir, binaryFileName)
const entryPoint = join(ROOT, 'config/scripts/desktop-build/orca-runtime-bun-entry.ts')
const bundledWorkerEntries = [
  join(ROOT, 'src/main/usage/scan-worker/usage-scan-worker-entry.ts'),
  join(ROOT, 'src/main/ai-vault-search/worker/session-search-worker-entry.ts'),
  join(ROOT, 'src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts'),
  join(ROOT, 'src/main/native-chat/agent-session-journal/journal-sql-reader-entry.ts'),
  join(ROOT, 'src/main/workspaces/catalog/worker/worktree-catalog-worker-entry.ts'),
  join(ROOT, 'src/main/workspaces/space-analysis/workspace-space-scan-worker-entry.ts'),
  join(ROOT, 'src/main/claude/transcripts/claude-conversation-fork-worker-entry.ts')
]

const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

mkdirSync(outDir, { recursive: true })
rmSync(runtimeBinPath, { force: true })

const externalModules = ['electron', 'node-pty', '@parcel/watcher', 'fsevents', 'cpu-features']
const bunArgs = [
  'build',
  entryPoint,
  ...bundledWorkerEntries,
  '--compile',
  '--minify',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-bunfig',
  '--aot',
  '--aot-allow-code-from-disk',
  ...(disableTrim ? [] : ['--trim']),
  ...(keepFunctionSource ? [] : ['--no-compile-function-source']),
  '--define',
  `__ORCA_CLI_VERSION__=${JSON.stringify(cliVersion)}`,
  '--define',
  '__ORCA_BUN_AOT__=true',
  '--define',
  '__ORCA_BUNDLED_AOT_WORKERS__=true',
  '--outfile',
  runtimeBinPath,
  ...externalModules.flatMap((mod) => ['--external', mod])
]

const compileStart = performance.now()
const compileResult = spawnSync(bunExecutable, bunArgs, { cwd: ROOT, stdio: 'inherit' })
if (compileResult.error) {
  throw new Error(`Failed to invoke ${bunExecutable}: ${compileResult.error.message}`)
}
if (compileResult.status !== 0) {
  throw new Error(
    `${bunExecutable} build --compile --aot failed with exit code ${compileResult.status ?? 'unknown'}`
  )
}
const compileMs = performance.now() - compileStart

if (process.platform !== 'win32') {
  chmodSync(runtimeBinPath, 0o755)
}
verifyNativeBinaryFormat(runtimeBinPath, process.platform, process.arch)

const binaryBytes = readFileSync(runtimeBinPath)
const fullSha256 = createHash('sha256').update(binaryBytes).digest('hex')
const buildHash = fullSha256.slice(0, 16)
writeFileSync(join(outDir, '.build-hash'), `${buildHash}\n`)
if (isReleaseAsset) {
  writeFileSync(`${runtimeBinPath}.sha256`, `${fullSha256}  ${binaryFileName}\n`)
}

const rawMb = (statSync(runtimeBinPath).size / (1024 * 1024)).toFixed(1)
const gzipMb = (gzipSync(binaryBytes, { level: 6 }).length / (1024 * 1024)).toFixed(1)
console.log(
  `[build-desktop-bun-aot] Built ${runtimeBinPath} in ${(compileMs / 1000).toFixed(1)}s (raw=${rawMb}MB, gzip=${gzipMb}MB, trim=${disableTrim ? 'off' : 'on'}, buildHash=${buildHash})`
)

if (shouldSmoke) {
  const isolatedCwd = mkdtempSync(join(tmpdir(), 'orca-desktop-bun-aot-smoke-'))
  try {
    const runProbe = (label, args, extraEnv = {}) => {
      const start = performance.now()
      const res = spawnSync(runtimeBinPath, args, {
        cwd: isolatedCwd,
        encoding: 'utf8',
        env: { ...process.env, ...extraEnv },
        timeout: 30_000
      })
      const ms = (performance.now() - start).toFixed(1)
      if (res.error || res.status !== 0) {
        throw new Error(
          `${label} failed (status=${res.status} error=${res.error?.message ?? 'none'}): ${res.stdout} ${res.stderr}`
        )
      }
      return { res, ms }
    }

    const directVer = runProbe('orca-runtime --version', ['--version'])
    if (directVer.res.stdout.trim() !== cliVersion) {
      throw new Error(
        `orca-runtime --version mismatch: expected ${cliVersion}, got ${directVer.res.stdout.trim()}`
      )
    }
    const cliVer = runProbe('orca-runtime --orca-internal-child cli --version', [
      '--orca-internal-child',
      'cli',
      '--version'
    ])
    if (cliVer.res.stdout.trim() !== cliVersion) {
      throw new Error(
        `internal cli --version mismatch: expected ${cliVersion}, got ${cliVer.res.stdout.trim()}`
      )
    }
    const daemonCheck = runProbe(
      'orca-runtime --orca-internal-child daemon-entry (load-check)',
      ['--orca-internal-child', 'daemon-entry'],
      { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
    )
    const relayCheck = runProbe(
      'orca-runtime --orca-internal-child daemon-relay-entry (load-check)',
      ['--orca-internal-child', 'daemon-relay-entry'],
      { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
    )
    const backendStart = performance.now()
    const backendUserData = join(isolatedCwd, 'backend-user-data')
    mkdirSync(backendUserData, { recursive: true })
    await new Promise((resolveBackend, rejectBackend) => {
      const child = spawn(runtimeBinPath, ['--orca-internal-child', 'backend-entry'], {
        cwd: isolatedCwd,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
      })
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          child.kill('SIGKILL')
          rejectBackend(new Error(`backend-entry IPC smoke timed out. stderr=${stderr}`))
        }
      }, 15_000)
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8')
      })
      child.on('message', (raw) => {
        if (settled || !raw || typeof raw !== 'object') {
          return
        }
        // Answer minimal usage control RPCs so usage-role bootstrap completes cleanly.
        if (raw.__orcaBackendIpc === 'port-msg' && raw.data?.type === 'request') {
          const req = raw.data
          const result =
            req.method === 'usage.catalog'
              ? { repos: [], worktrees: [] }
              : req.method === 'usage.telemetry.enabled'
                ? false
                : []
          child.send({
            __orcaBackendIpc: 'port-msg',
            portId: raw.portId,
            data: { type: 'response', id: req.id, result }
          })
          return
        }
        if (raw.__orcaBackendIpc === 'child' && raw.data?.type === 'ready') {
          settled = true
          clearTimeout(timer)
          child.kill('SIGTERM')
          child.once('exit', () => resolveBackend())
        } else if (raw.__orcaBackendIpc === 'child' && raw.data?.type === 'failed') {
          settled = true
          clearTimeout(timer)
          child.kill('SIGKILL')
          rejectBackend(new Error(`backend-entry reported failed startup. stderr=${stderr}`))
        }
      })
      child.once('exit', (code) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          rejectBackend(new Error(`backend-entry exited early (code=${code}). stderr=${stderr}`))
        }
      })
      child.send({
        __orcaBackendIpc: 'parent',
        portIds: [1],
        data: {
          type: 'bootstrap',
          config: {
            protocol: 1,
            requiredCapabilities: ['usage'],
            services: ['usage'],
            build: cliVersion,
            paths: {
              userData: backendUserData
            },
            appPath: isolatedCwd,
            isPackaged: false
          }
        }
      })
    })
    const backendMs = (performance.now() - backendStart).toFixed(1)
    const utilityStart = performance.now()
    await new Promise((resolveUtility, rejectUtility) => {
      const child = spawn(runtimeBinPath, ['--orca-internal-child', 'utility-worker-host-entry'], {
        cwd: isolatedCwd,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
      })
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          child.kill('SIGKILL')
          rejectUtility(new Error(`utility-worker-host-entry smoke timed out. stderr=${stderr}`))
        }
      }, 15_000)
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8')
      })
      child.on('message', (raw) => {
        if (settled || !raw || typeof raw !== 'object') {
          return
        }
        if (raw.__orcaBackendIpc === 'child' && raw.data?.type === 'ready') {
          child.send({
            __orcaBackendIpc: 'parent',
            portIds: [1],
            data: {
              type: 'spawn',
              id: 1,
              name: 'orca-worktree-catalog',
              filename: '/nonexistent/worktree-catalog-worker-entry.js'
            }
          })
        } else if (raw.__orcaBackendIpc === 'port-msg' && raw.data?.type === 'loaded') {
          settled = true
          clearTimeout(timer)
          child.kill('SIGTERM')
          child.once('exit', () => resolveUtility())
        } else if (raw.__orcaBackendIpc === 'port-msg' && raw.data?.type === 'error') {
          settled = true
          clearTimeout(timer)
          child.kill('SIGKILL')
          rejectUtility(
            new Error(
              `utility-worker-host-entry worker failed to load: ${JSON.stringify(raw.data.error)} stderr=${stderr}`
            )
          )
        }
      })
      child.once('exit', (code) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          rejectUtility(
            new Error(`utility-worker-host-entry exited early (code=${code}). stderr=${stderr}`)
          )
        }
      })
    })
    const utilityMs = (performance.now() - utilityStart).toFixed(1)
    const scannerStart = performance.now()
    await new Promise((resolveScanner, rejectScanner) => {
      const child = spawn(
        runtimeBinPath,
        ['--orca-internal-child', 'session-scanner-service-entry'],
        {
          cwd: isolatedCwd,
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          env: { ...process.env, HOME: isolatedCwd, USERPROFILE: isolatedCwd }
        }
      )
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          child.kill('SIGKILL')
          rejectScanner(
            new Error(`session-scanner-service-entry smoke timed out. stderr=${stderr}`)
          )
        }
      }, 15_000)
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8')
      })
      child.on('message', (raw) => {
        if (settled || !raw || typeof raw !== 'object') {
          return
        }
        if (raw.type === 'ready') {
          child.send({ type: 'request', id: 1, operation: 'searchStatus' })
        } else if (raw.type === 'result' && raw.id === 1) {
          settled = true
          clearTimeout(timer)
          child.kill('SIGTERM')
          child.once('exit', () => resolveScanner())
        } else if (raw.type === 'error' && raw.id === 1) {
          settled = true
          clearTimeout(timer)
          child.kill('SIGKILL')
          rejectScanner(
            new Error(
              `session-scanner-service-entry failed: ${JSON.stringify(raw)} stderr=${stderr}`
            )
          )
        }
      })
      child.once('exit', (code) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          rejectScanner(
            new Error(`session-scanner-service-entry exited early (code=${code}). stderr=${stderr}`)
          )
        }
      })
      child.send({
        type: 'init',
        protocol: 2,
        sessionParseCache: { enabled: false },
        sessionSearch: {
          dbPath: join(isolatedCwd, 'search.db'),
          settings: { enabled: true, retentionDays: 30 }
        }
      })
    })
    const scannerMs = (performance.now() - scannerStart).toFixed(1)
    console.log(
      `[build-desktop-bun-aot] Smoke PASSED: cli=${directVer.ms}ms, internal-cli=${cliVer.ms}ms, daemon-load=${daemonCheck.ms}ms, relay-load=${relayCheck.ms}ms, backend-usage-ready=${backendMs}ms, utility-worker-load=${utilityMs}ms, scanner-search=${scannerMs}ms`
    )
  } catch (error) {
    // Never leave a smoke-failed binary behind for optional CI release uploaders.
    rmSync(runtimeBinPath, { force: true })
    rmSync(`${runtimeBinPath}.sha256`, { force: true })
    rmSync(join(outDir, '.build-hash'), { force: true })
    throw error
  } finally {
    rmSync(isolatedCwd, { recursive: true, force: true })
  }
}
