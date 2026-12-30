#!/usr/bin/env node
// Compile `orca-daemon-runtime`: only the terminal daemon, with Bun AOT. "JIT" in these names is historical.
import '../test-runtime/environment/remove-live-orca-env.mjs'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { verifyNativeBinaryFormat } from '../native-build/native-binary-format.mjs'
import {
  BUN_AOT_UNSHIPPED_EXTERNALS,
  bunAotDaemonTrimRemove,
  runBunAotBuild
} from './bun-aot-compile.mjs'
import { mergePortableAotOrderFiles, supportsBunAotOrder } from './bun-aot-order-file.mjs'
import { BUN_AOT_TSCONFIG } from './bun-aot-typed-source.mjs'
import { assertMacBunUuid, compileWithBun } from './mac-bun-compiler.mjs'

const ROOT = join(import.meta.dirname, '../../..')
const argv = process.argv.slice(2)
const outDirIndex = argv.indexOf('--out-dir')
const outDir = resolve(
  outDirIndex === -1 ? join(ROOT, 'out/desktop-daemon-jit') : argv[outDirIndex + 1]
)
const versionIndex = argv.indexOf('--app-version')
const appVersion =
  versionIndex === -1
    ? JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
    : argv[versionIndex + 1]
const bunExecutable = process.env.ORCAD_BUN_EXECUTABLE || 'bun'
const recordOrder = argv.includes('--record-order')
// macOS takes no trim, startup order or strict eval ban: trimmed builds start slower there (more __TEXT segments).
const isMac = process.platform === 'darwin'
const disableAotOrder = argv.includes('--no-aot-order')
const orderFilePath = join(ROOT, 'config/scripts/desktop-build/orca-daemon-aot.order')
const bunSupportsOrder = supportsBunAotOrder(bunExecutable, ROOT)
if (recordOrder && process.platform !== 'linux') {
  throw new Error('--record-order is only supported on Linux (Bun --aot-record-order limitation).')
}
if (recordOrder && !bunSupportsOrder) {
  throw new Error('--record-order requires Bun 1.5.0 or newer.')
}
const useAotOrder =
  !recordOrder && !disableAotOrder && !isMac && existsSync(orderFilePath) && bunSupportsOrder
const stageDir = recordOrder ? mkdtempSync(join(tmpdir(), 'orca-daemon-aot-order-')) : null
const outFile = join(
  stageDir ?? outDir,
  `orca-daemon-runtime${process.platform === 'win32' ? '.exe' : ''}`
)

function assertSucceeded(command, result) {
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} failed (status=${result.status}): ${result.error?.message ?? result.stderr ?? ''}`
    )
  }
  return result.stdout
}

try {
  if (!recordOrder) {
    mkdirSync(outDir, { recursive: true })
  }
  const compiled = runBunAotBuild(
    bunExecutable,
    {
      entrypoints: [join(ROOT, 'config/scripts/desktop-build/orca-daemon-runtime-bun-entry.ts')],
      minify: true,
      format: 'esm',
      conditions: ['orca-source'],
      tsconfig: BUN_AOT_TSCONFIG,
      define: {
        __ORCA_BUN_AOT__: 'true',
        __ORCA_DAEMON_VERSION__: JSON.stringify(appVersion)
      },
      stubUnshippedExternals: BUN_AOT_UNSHIPPED_EXTERNALS,
      stubWorkerThreads: true,
      compile: {
        outfile: outFile,
        aot: true,
        ...(recordOrder ? { aotRecordOrder: true } : {}),
        ...(useAotOrder ? { aotOrder: orderFilePath } : {}),
        autoloadDotenv: false,
        autoloadBunfig: false,
        functionSource: false,
        ...(isMac
          ? {}
          : {
              disallowCodeGenerationFromStrings: 'strict',
              trim: { remove: bunAotDaemonTrimRemove(process.platform) }
            })
      }
    },
    ROOT,
    compileWithBun
  )
  assertSucceeded(bunExecutable, compiled)
  if (process.platform !== 'win32') {
    chmodSync(outFile, 0o755)
  }
  if (process.platform === 'darwin') {
    assertMacBunUuid(outFile)
  }
  verifyNativeBinaryFormat(outFile, process.platform, process.arch)
  if (recordOrder) {
    const orderOutDir = join(stageDir, 'orders')
    mkdirSync(orderOutDir, { recursive: true })
    const liveOrder = join(orderOutDir, 'daemon-live.order')
    const loadOrder = join(orderOutDir, 'daemon-load.order')
    const idOrder = join(orderOutDir, 'identity.order')
    const sockPath = join(stageDir, 'record.sock')
    const tokenPath = join(stageDir, 'record.tok')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(tokenPath, 'order-record-token')
    await new Promise((resolveLive, rejectLive) => {
      const child = spawn(
        outFile,
        ['--orca-internal-child', 'daemon-entry', '--socket', sockPath, '--token', tokenPath],
        {
          stdio: ['ignore', 'ignore', 'pipe'],
          env: { ...process.env, BUN_AOT_ORDER_OUT: liveOrder }
        }
      )
      let stderr = ''
      let settled = false
      const finish = (error) => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(stopTimer)
        clearTimeout(failTimer)
        if (error) {
          rejectLive(error)
        } else {
          resolveLive()
        }
      }
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8')
      })
      let stopRequested = false
      const stopTimer = setTimeout(() => {
        stopRequested = true
        try {
          child.kill('SIGTERM')
        } catch {}
      }, 600)
      const failTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {}
        finish(new Error(`daemon-entry --record-order timed out: ${stderr}`))
      }, 15_000)
      child.once('error', finish)
      child.once('exit', (code, signal) => {
        const stopped = stopRequested && (code === 0 || signal === 'SIGTERM')
        finish(
          stopped && existsSync(liveOrder)
            ? null
            : new Error(`daemon-entry --record-order failed (${signal ?? code}): ${stderr}`)
        )
      })
    })
    assertSucceeded(
      outFile,
      spawnSync(outFile, ['--orca-internal-child', 'daemon-entry'], {
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, ORCA_DAEMON_ENTRY_LOAD_CHECK: '1', BUN_AOT_ORDER_OUT: loadOrder }
      })
    )
    assertSucceeded(
      outFile,
      spawnSync(outFile, ['--identity'], {
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, BUN_AOT_ORDER_OUT: idOrder }
      })
    )
    const summary = mergePortableAotOrderFiles([liveOrder, loadOrder, idOrder], orderFilePath)
    console.log(
      `[build-daemon-jit] Recorded portable AOT order profile ${orderFilePath} (${summary.lineCount} lines, ${summary.moduleCount} modules, ${summary.functionCount} functions)`
    )
  } else {
    const loadCheck = spawnSync(outFile, ['--orca-internal-child', 'daemon-entry'], {
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
    })
    assertSucceeded(outFile, loadCheck)
    const identity = assertSucceeded(
      outFile,
      spawnSync(outFile, ['--identity'], { encoding: 'utf8', timeout: 30_000 })
    ).trim()
    if (identity !== `${appVersion} ${process.platform}-${process.arch}`) {
      throw new Error(`Built the wrong runtime: ${identity}`)
    }
    console.log(
      `[build-daemon-jit] Built ${outFile} (${(statSync(outFile).size / 1024 / 1024).toFixed(1)}MB, aotOrder=${useAotOrder ? 'on' : 'off'})`
    )
  }
} finally {
  if (stageDir) {
    rmSync(stageDir, { recursive: true, force: true })
  }
}
