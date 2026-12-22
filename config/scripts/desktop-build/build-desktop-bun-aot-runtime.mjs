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
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { gzipSync } from 'node:zlib'
import { verifyNativeBinaryFormat } from '../native-build/native-binary-format.mjs'
import { resolveBundledBunAotCliVersion } from '../../bundled-bun-aot-runtime.cjs'
import { createScannerSmokeFixture } from './scanner-smoke-fixture.mjs'
import { mergePortableAotOrderFiles, supportsBunAotOrder } from './bun-aot-order-file.mjs'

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
const recordOrder = argv.includes('--record-order')
const disableAotOrder = argv.includes('--no-aot-order')
const defaultOrderFilePath = join(ROOT, 'config/scripts/desktop-build/orca-runtime-aot.order')
const hasExplicitOrderFlag = argv.includes('--aot-order')
const rawExplicitOrderArg = argValue('--aot-order')
if (hasExplicitOrderFlag && (!rawExplicitOrderArg || rawExplicitOrderArg.startsWith('--'))) {
  throw new Error('--aot-order requires a file path (pass ./--name if the file starts with --).')
}
const explicitOrderFilePath = rawExplicitOrderArg ? resolve(rawExplicitOrderArg) : null
const orderFilePath = explicitOrderFilePath ?? defaultOrderFilePath
const bunSupportsOrder = supportsBunAotOrder(bunExecutable, ROOT)
if (
  explicitOrderFilePath &&
  !recordOrder &&
  !disableAotOrder &&
  !existsSync(explicitOrderFilePath)
) {
  throw new Error(`--aot-order profile not found: ${explicitOrderFilePath}`)
}
const useAotOrder =
  !recordOrder && !disableAotOrder && existsSync(orderFilePath) && bunSupportsOrder
if (recordOrder && process.platform !== 'linux') {
  throw new Error('--record-order is only supported on Linux (Bun --aot-record-order limitation).')
}
if (recordOrder && !bunSupportsOrder) {
  throw new Error('--record-order requires Bun 1.5.0 or newer.')
}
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

const { version: rootPackageVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const cliVersion = resolveBundledBunAotCliVersion(rootPackageVersion)

const buildHashPath = join(outDir, '.build-hash')
const sha256Path = `${runtimeBinPath}.sha256`
if (!recordOrder) {
  mkdirSync(outDir, { recursive: true })
  rmSync(runtimeBinPath, { force: true })
  rmSync(sha256Path, { force: true })
  rmSync(buildHashPath, { force: true })
}

// Stage in a separate temp dir when --smoke or --record-order is enabled so outDir has zero assets until validated.
const stageDir =
  shouldSmoke || recordOrder ? mkdtempSync(join(tmpdir(), 'orca-desktop-bun-aot-stage-')) : null
const buildBinPath = stageDir ? join(stageDir, binaryFileName) : runtimeBinPath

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
  ...(recordOrder ? ['--aot-record-order'] : []),
  ...(useAotOrder ? [`--aot-order=${orderFilePath}`] : []),
  ...(disableTrim ? [] : ['--trim']),
  ...(keepFunctionSource ? [] : ['--no-compile-function-source']),
  '--define',
  `__ORCA_CLI_VERSION__=${JSON.stringify(cliVersion)}`,
  '--define',
  '__ORCA_BUN_AOT__=true',
  '--define',
  '__ORCA_BUNDLED_AOT_WORKERS__=true',
  '--define',
  '__ORCA_DESKTOP_AOT_USAGE_ONLY__=true',
  '--outfile',
  buildBinPath,
  ...externalModules.flatMap((mod) => ['--external', mod])
]

function promoteBinary(sourcePath, targetPath) {
  if (sourcePath === targetPath) {
    return
  }
  try {
    renameSync(sourcePath, targetPath)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'EXDEV') {
      copyFileSync(sourcePath, targetPath)
      if (process.platform !== 'win32') {
        chmodSync(targetPath, 0o755)
      }
      return
    }
    throw error
  }
}

function waitForChildExit(child, signal) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  return new Promise((resolveExit) => {
    let done = false
    const finish = () => {
      if (!done) {
        done = true
        clearTimeout(fallbackTimer)
        resolveExit()
      }
    }
    const fallbackTimer = setTimeout(() => {
      if (signal === null) {
        try {
          child.kill('SIGKILL')
        } catch {}
      }
      finish()
    }, 3_000)
    fallbackTimer.unref?.()
    child.once('exit', finish)
    if (signal !== null) {
      try {
        child.kill(signal)
      } catch {
        finish()
      }
    }
  })
}

try {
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
    chmodSync(buildBinPath, 0o755)
  }
  verifyNativeBinaryFormat(buildBinPath, process.platform, process.arch)

  const binaryBytes = readFileSync(buildBinPath)
  const fullSha256 = createHash('sha256').update(binaryBytes).digest('hex')
  const buildHash = fullSha256.slice(0, 16)
  const rawMb = (statSync(buildBinPath).size / (1024 * 1024)).toFixed(1)
  const gzipInfo = isReleaseAsset
    ? ''
    : `, gzip=${(gzipSync(binaryBytes, { level: 6 }).length / (1024 * 1024)).toFixed(1)}MB`

  if (shouldSmoke || recordOrder) {
    const isolatedCwd = mkdtempSync(join(tmpdir(), 'orca-desktop-bun-aot-smoke-'))
    const orderOutDir = recordOrder ? join(isolatedCwd, 'aot-orders') : null
    if (orderOutDir) {
      mkdirSync(orderOutDir, { recursive: true })
    }
    const orderEnv = (name) =>
      orderOutDir ? { BUN_AOT_ORDER_OUT: join(orderOutDir, `${name}.order`) } : {}
    const probeTimeoutMs = recordOrder ? 60_000 : 15_000
    try {
      const runProbe = (label, args, extraEnv = {}) => {
        const start = performance.now()
        const res = spawnSync(buildBinPath, args, {
          cwd: isolatedCwd,
          encoding: 'utf8',
          env: { ...process.env, ...extraEnv },
          timeout: recordOrder ? 60_000 : 30_000
        })
        const ms = (performance.now() - start).toFixed(1)
        if (res.error || res.status !== 0) {
          throw new Error(
            `${label} failed (status=${res.status} error=${res.error?.message ?? 'none'}): ${res.stdout} ${res.stderr}`
          )
        }
        return { res, ms }
      }

      const directVer = runProbe('orca-runtime --version', ['--version'], orderEnv('cli'))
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
        { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1', ...orderEnv('daemon') }
      )
      const relayCheck = runProbe(
        'orca-runtime --orca-internal-child daemon-relay-entry (load-check)',
        ['--orca-internal-child', 'daemon-relay-entry'],
        { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1', ...orderEnv('relay') }
      )
      const backendStart = performance.now()
      const backendUserData = join(isolatedCwd, 'backend-user-data')
      mkdirSync(backendUserData, { recursive: true })
      await new Promise((resolveBackend, rejectBackend) => {
        const child = spawn(buildBinPath, ['--orca-internal-child', 'backend-entry'], {
          cwd: isolatedCwd,
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          env: { ...process.env, ...orderEnv('backend') }
        })
        let stderr = ''
        let settled = false
        const settle = (signal, error) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          void waitForChildExit(child, signal).then(() => {
            if (error) {
              rejectBackend(error)
            } else {
              resolveBackend()
            }
          })
        }
        const timer = setTimeout(() => {
          settle('SIGKILL', new Error(`backend-entry IPC smoke timed out. stderr=${stderr}`))
        }, probeTimeoutMs)
        child.once('error', (error) => {
          settle('SIGKILL', new Error(`backend-entry spawn error: ${error.message}`))
        })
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
            settle('SIGTERM')
          } else if (raw.__orcaBackendIpc === 'child' && raw.data?.type === 'failed') {
            settle('SIGKILL', new Error(`backend-entry reported failed startup. stderr=${stderr}`))
          }
        })
        child.once('exit', (code) => {
          settle(
            'SIGKILL',
            new Error(`backend-entry exited early (code=${code}). stderr=${stderr}`)
          )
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
      const smokeJournalDb = join(isolatedCwd, 'smoke-journal.db')
      const smokeDb = new DatabaseSync(smokeJournalDb)
      try {
        smokeDb.exec('PRAGMA journal_mode = WAL')
      } finally {
        smokeDb.close()
      }
      await new Promise((resolveUtility, rejectUtility) => {
        const child = spawn(buildBinPath, ['--orca-internal-child', 'utility-worker-host-entry'], {
          cwd: isolatedCwd,
          stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
          env: { ...process.env, ...orderEnv('utility') }
        })
        let stderr = ''
        let settled = false
        const settle = (signal, error) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          void waitForChildExit(child, signal).then(() => {
            if (error) {
              rejectUtility(error)
            } else {
              resolveUtility()
            }
          })
        }
        const timer = setTimeout(() => {
          settle(
            'SIGKILL',
            new Error(`utility-worker-host-entry smoke timed out. stderr=${stderr}`)
          )
        }, probeTimeoutMs)
        child.once('error', (error) => {
          settle('SIGKILL', new Error(`utility-worker-host-entry spawn error: ${error.message}`))
        })
        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8')
        })
        const loadedPorts = new Set()
        let lastWorkerMessage = ''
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
            child.send({
              __orcaBackendIpc: 'parent',
              portIds: [2],
              data: {
                type: 'spawn',
                id: 2,
                name: 'orca-journal-sql-reader',
                filename: '/nonexistent/journal-sql-reader-entry.js',
                workerData: {
                  filename: smokeJournalDb,
                  originalFilename: smokeJournalDb
                }
              }
            })
          } else if (raw.__orcaBackendIpc === 'port-msg' && raw.data?.type === 'loaded') {
            loadedPorts.add(raw.portId)
            if (loadedPorts.has(1) && loadedPorts.has(2)) {
              settle('SIGTERM')
            }
          } else if (
            raw.__orcaBackendIpc === 'port-msg' &&
            raw.data?.type === 'json-message' &&
            typeof raw.data.json === 'string'
          ) {
            lastWorkerMessage = raw.data.json
            if (raw.data.json.includes('"type":"failed"')) {
              settle(
                'SIGKILL',
                new Error(
                  `utility-worker-host-entry worker (portId=${raw.portId}) reported failure: ${raw.data.json} stderr=${stderr}`
                )
              )
            }
          } else if (
            raw.__orcaBackendIpc === 'port-msg' &&
            (raw.data?.type === 'error' || raw.data?.type === 'exit')
          ) {
            settle(
              'SIGKILL',
              new Error(
                `utility-worker-host-entry worker (portId=${raw.portId}) failed: ${JSON.stringify(raw.data)} lastMessage=${lastWorkerMessage} stderr=${stderr}`
              )
            )
          }
        })
        child.once('exit', (code) => {
          settle(
            'SIGKILL',
            new Error(`utility-worker-host-entry exited early (code=${code}). stderr=${stderr}`)
          )
        })
      })
      const utilityMs = (performance.now() - utilityStart).toFixed(1)
      const scannerStart = performance.now()
      const fixture = await createScannerSmokeFixture(isolatedCwd, recordOrder)
      await new Promise((resolveScanner, rejectScanner) => {
        const child = spawn(
          buildBinPath,
          ['--orca-internal-child', 'session-scanner-service-entry'],
          {
            cwd: isolatedCwd,
            stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
            env: { ...fixture.env, ...orderEnv('scanner') }
          }
        )
        let stderr = ''
        let settled = false
        let querySent = false
        const settle = (signal, error) => {
          if (settled) {
            return
          }
          settled = true
          clearTimeout(timer)
          void waitForChildExit(child, signal).then(() => {
            if (error) {
              rejectScanner(error)
            } else {
              resolveScanner()
            }
          })
        }
        const timer = setTimeout(() => {
          settle(
            'SIGKILL',
            new Error(`session-scanner-service-entry smoke timed out. stderr=${stderr}`)
          )
        }, probeTimeoutMs)
        child.once('error', (error) => {
          settle(
            'SIGKILL',
            new Error(`session-scanner-service-entry spawn error: ${error.message}`)
          )
        })
        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString('utf8')
        })
        child.on('message', (raw) => {
          if (settled || !raw || typeof raw !== 'object') {
            return
          }
          const searchReady = recordOrder
            ? raw.type === 'searchState' && raw.idle
            : raw.type === 'ready'
          if (raw.type === 'sessionSearchRoots' && typeof raw.id === 'number') {
            child.send({ type: 'sessionSearchRoots', id: raw.id, roots: fixture.roots })
          } else if (searchReady && !querySent) {
            if (!fixture.isComplete(raw.status)) {
              settle('SIGKILL', new Error('Incomplete scanner profile import'))
              return
            }
            querySent = true
            child.send({
              type: 'request',
              id: 1,
              operation: 'searchSessions',
              request: { query: fixture.query, limit: 5 }
            })
          } else if (raw.type === 'result' && raw.id === 1) {
            if (
              raw.operation !== 'searchSessions' ||
              raw.value?.kind !== 'results' ||
              !Array.isArray(raw.value.hits) ||
              (recordOrder && raw.value.hits.length === 0)
            ) {
              settle(
                'SIGKILL',
                new Error(
                  `session-scanner-service-entry searchSessions returned unexpected results: ${JSON.stringify(raw)} stderr=${stderr}`
                )
              )
              return
            }
            try {
              child.send({ type: 'shutdown' })
            } catch {
              settle('SIGTERM')
              return
            }
            settle(null)
          } else if (raw.type === 'error' && raw.id === 1) {
            settle(
              'SIGKILL',
              new Error(
                `session-scanner-service-entry failed: ${JSON.stringify(raw)} stderr=${stderr}`
              )
            )
          }
        })
        child.once('exit', (code) => {
          settle(
            'SIGKILL',
            new Error(`session-scanner-service-entry exited early (code=${code}). stderr=${stderr}`)
          )
        })
        child.send({
          type: 'init',
          protocol: 2,
          sessionParseCache: null,
          sessionSearch: {
            databasePath: join(isolatedCwd, 'search.db'),
            settings: fixture.settings,
            roots: fixture.roots
          }
        })
      })
      const scannerMs = (performance.now() - scannerStart).toFixed(1)
      console.log(
        `[build-desktop-bun-aot] Smoke PASSED: cli=${directVer.ms}ms, internal-cli=${cliVer.ms}ms, daemon-load=${daemonCheck.ms}ms, relay-load=${relayCheck.ms}ms, backend-usage-ready=${backendMs}ms, utility-worker-load=${utilityMs}ms, scanner-search=${scannerMs}ms`
      )
      if (orderOutDir) {
        const orderInputs = ['daemon', 'scanner', 'backend', 'utility', 'relay', 'cli'].map(
          (name) => join(orderOutDir, `${name}.order`)
        )
        const missingOrders = orderInputs.filter(
          (file) => !existsSync(file) || !/^F\s/m.test(readFileSync(file, 'utf8'))
        )
        if (missingOrders.length > 0) {
          throw new Error(
            `--record-order expected recorded functions in all order files; missing/header-only: ${missingOrders.join(', ')}`
          )
        }
        const summary = mergePortableAotOrderFiles(orderInputs, orderFilePath)
        console.log(
          `[build-desktop-bun-aot] Recorded portable AOT order profile ${orderFilePath} (${summary.lineCount} lines, ${summary.moduleCount} modules, ${summary.functionCount} functions)`
        )
      }
    } finally {
      try {
        rmSync(isolatedCwd, { recursive: true, force: true })
      } catch {}
    }
  }

  if (!recordOrder) {
    promoteBinary(buildBinPath, runtimeBinPath)
    writeFileSync(buildHashPath, `${buildHash}\n`)
    if (isReleaseAsset) {
      writeFileSync(sha256Path, `${fullSha256}  ${binaryFileName}\n`)
    }
    console.log(
      `[build-desktop-bun-aot] Built ${runtimeBinPath} in ${(compileMs / 1000).toFixed(1)}s (raw=${rawMb}MB${gzipInfo}, trim=${disableTrim ? 'off' : 'on'}, aotOrder=${useAotOrder ? 'on' : 'off'}, buildHash=${buildHash})`
    )
  }
} finally {
  if (stageDir) {
    try {
      rmSync(stageDir, { recursive: true, force: true })
    } catch {}
  }
}
