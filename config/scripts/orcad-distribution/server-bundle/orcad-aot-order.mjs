import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import {
  mergePortableAotOrderFiles,
  supportsBunAotOrder
} from '../../desktop-build/bun-aot-order-file.mjs'

export const DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH =
  'config/scripts/orcad-distribution/server-bundle/orcad-aot.order'

/** Resolves `--no-aot-order` and `--record-order` flags for `build-orcad-bun.mjs`. */
export function resolveOrcadAotOrderConfig({ argv, root, bunExecutable, enableAot }) {
  if (argv.some((token) => token === '--aot-order' || token.startsWith('--aot-order='))) {
    throw new Error(
      `--aot-order custom paths are not supported; regenerate ${DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH} with --record-order or pass --no-aot-order.`
    )
  }
  const recordOrder = argv.includes('--record-order')
  const disableAotOrder = argv.includes('--no-aot-order')
  if (recordOrder && disableAotOrder) {
    throw new Error('--record-order cannot be combined with --no-aot-order.')
  }
  const orderFilePath = join(root, DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH)
  const bunSupportsOrder = enableAot ? supportsBunAotOrder(bunExecutable, root) : false

  if (recordOrder) {
    if (!enableAot) {
      throw new Error('--record-order requires native --aot support.')
    }
    if (process.platform !== 'linux') {
      throw new Error(
        '--record-order is only supported on Linux (Bun --aot-record-order limitation).'
      )
    }
    if (!bunSupportsOrder) {
      throw new Error('--record-order requires Bun 1.5.0 or newer.')
    }
  }

  const useAotOrder =
    enableAot && !recordOrder && !disableAotOrder && existsSync(orderFilePath) && bunSupportsOrder

  return {
    recordOrder,
    orderFilePath,
    bunOrderArgPath: DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH,
    useAotOrder
  }
}

/** Builds an instrumented `orcad` AOT binary in a temp dir, runs startup probes, and writes a portable `.order` profile. */
export function recordOrcadAotOrderProfile({
  bunExecutable,
  root,
  baseBunArgs,
  orderFilePath,
  rootPackageVersion
}) {
  const tempBase = resolve(tmpdir())
  const stageDir = mkdtempSync(join(tempBase, 'orcad-bun-aot-order-stage-'))
  const isolatedCwd = mkdtempSync(join(tempBase, 'orcad-bun-aot-order-probes-'))
  const orderOutDir = join(stageDir, 'aot-order')
  const stageBinPath = join(stageDir, 'orcad')
  try {
    mkdirSync(orderOutDir, { recursive: true })
    const compileArgs = [...baseBunArgs, '--aot-record-order', '--outfile', stageBinPath]
    const compileResult = spawnSync(bunExecutable, compileArgs, { cwd: root, stdio: 'inherit' })
    if (compileResult.error || compileResult.status !== 0) {
      throw new Error(
        `bun build --compile --aot-record-order failed (status=${compileResult.status ?? 'unknown'} error=${compileResult.error?.message ?? 'none'})`
      )
    }
    const probes = [
      { name: 'loadcheck', args: ['--orcad-smoke-load-check'], extraEnv: {} },
      {
        name: 'daemon',
        args: ['--orca-internal-child', 'daemon-entry'],
        extraEnv: { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
      },
      {
        name: 'relay',
        args: ['--orca-internal-child', 'daemon-relay-entry'],
        extraEnv: { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
      },
      {
        name: 'cli',
        args: ['--orca-internal-child', 'cli', '--version'],
        extraEnv: {},
        expectedStdout: rootPackageVersion
      },
      { name: 'version', args: ['--version'], extraEnv: {} }
    ]
    const orderInputs = []
    for (const probe of probes) {
      const orderOut = join(orderOutDir, `${probe.name}.order`)
      orderInputs.push(orderOut)
      const res = spawnSync(stageBinPath, probe.args, {
        cwd: isolatedCwd,
        encoding: 'utf8',
        env: { ...process.env, ...probe.extraEnv, BUN_AOT_ORDER_OUT: orderOut },
        timeout: 60_000
      })
      if (res.error || res.status !== 0) {
        throw new Error(
          `[build-orcad-bun] --record-order probe ${probe.name} failed (status=${res.status} error=${res.error?.message ?? 'none'}): ${res.stdout} ${res.stderr}`
        )
      }
      if (probe.expectedStdout && res.stdout.trim() !== probe.expectedStdout) {
        throw new Error(
          `[build-orcad-bun] --record-order probe ${probe.name} stdout mismatch: expected ${probe.expectedStdout}, got ${res.stdout.trim()}`
        )
      }
    }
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
      `[build-orcad-bun] Recorded portable AOT order profile ${orderFilePath} (${summary.lineCount} lines, ${summary.moduleCount} modules, ${summary.functionCount} functions)`
    )
  } finally {
    try {
      rmSync(isolatedCwd, { recursive: true, force: true })
    } catch {}
    try {
      rmSync(stageDir, { recursive: true, force: true })
    } catch {}
  }
}
