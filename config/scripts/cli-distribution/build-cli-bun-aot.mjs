#!/usr/bin/env node
// Compile a standalone Bun AOT `orca` CLI executable with `--aot --trim --no-compile-function-source`
// so CLI invocations start in ~20ms (~22 MB RSS) without booting Electron via ELECTRON_RUN_AS_NODE.
import '../test-runtime/environment/remove-live-orca-env.mjs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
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
import {
  buildOrcadChild,
  ORCAD_CHILD_ENTRY_POINTS,
  ORCAD_EXTERNAL_MODULES,
  orcadChildOutputFilename
} from '../orcad-distribution/server-bundle/orcad-entry-build.mjs'
import { BUN_AOT_CLI_TRIM_REMOVE, runBunAotBuild } from '../desktop-build/bun-aot-compile.mjs'
import {
  mergePortableAotOrderFiles,
  supportsBunAotOrder
} from '../desktop-build/bun-aot-order-file.mjs'
import {
  BUN_AOT_TSCONFIG,
  BUN_AOT_TYPED_SOURCE_ARGS
} from '../desktop-build/bun-aot-typed-source.mjs'
import { verifyNativeBinaryFormat } from '../native-build/native-binary-format.mjs'

const ROOT = join(import.meta.dirname, '../../..')
const argv = process.argv.slice(2)

function argValue(flag) {
  const index = argv.indexOf(flag)
  return index !== -1 && index + 1 < argv.length ? argv[index + 1] : null
}

const bunExecutable = process.env.ORCAD_BUN_EXECUTABLE || 'bun'
const outDir = resolve(
  argValue('--out-dir') ?? argValue('--out') ?? join(ROOT, 'out', 'cli-bun-aot')
)
const shouldSmoke = argv.includes('--smoke')
const explainKind = argValue('--explain')
const recordOrder = argv.includes('--record-order')
const disableAotOrder = argv.includes('--no-aot-order')
const orderFilePath = join(ROOT, 'config/scripts/cli-distribution/orca-cli-aot.order')
const isWindows = process.platform === 'win32'
// macOS takes no trim, startup order or strict eval ban: trimmed builds start slower there (more __TEXT segments).
const isMac = process.platform === 'darwin'
const exeSuffix = isWindows ? '.exe' : ''

const helpRes = spawnSync(bunExecutable, ['build', '--help'], { cwd: ROOT, encoding: 'utf8' })
const helpText = `${helpRes.stdout ?? ''}\n${helpRes.stderr ?? ''}`
if (helpRes.status !== 0 || !helpText.includes('--aot')) {
  throw new Error(
    `[build-cli-bun-aot] ${bunExecutable} does not support --aot; install Bun canary or set ORCAD_BUN_EXECUTABLE.`
  )
}
const supportsTrim = !isMac && helpText.includes('--trim')
const supportsNoSource = helpText.includes('--no-compile-function-source')
const bunSupportsOrder = supportsBunAotOrder(bunExecutable, ROOT)
if (recordOrder && process.platform !== 'linux') {
  throw new Error('--record-order is only supported on Linux (Bun --aot-record-order limitation).')
}
if (recordOrder && explainKind) {
  throw new Error('--record-order cannot be combined with --explain.')
}
if (recordOrder && !bunSupportsOrder) {
  throw new Error('--record-order requires Bun 1.5.0 or newer.')
}
const useAotOrder =
  !recordOrder && !disableAotOrder && !isMac && existsSync(orderFilePath) && bunSupportsOrder
const stageDir = recordOrder ? mkdtempSync(join(tmpdir(), 'orca-cli-aot-order-')) : null
const cliBinPath = join(stageDir ?? outDir, `orca${exeSuffix}`)

try {
  if (!recordOrder) {
    mkdirSync(outDir, { recursive: true })
  }

  const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  const externals = [...ORCAD_EXTERNAL_MODULES, 'cpu-features']
  const entryPoint = join(ROOT, 'src', 'cli', 'index.ts')

  const buildStart = performance.now()
  const compileRes = explainKind
    ? spawnSync(
        bunExecutable,
        [
          'build',
          entryPoint,
          '--compile',
          '--minify',
          '--aot',
          ...BUN_AOT_TYPED_SOURCE_ARGS,
          ...(supportsTrim ? ['--trim'] : []),
          ...(supportsNoSource ? ['--no-compile-function-source'] : []),
          ...(useAotOrder ? [`--aot-order=${orderFilePath}`] : []),
          ...(isMac ? [] : ['--disallow-code-generation-from-strings=strict']),
          `--explain=${explainKind}`,
          '--define',
          `__ORCA_CLI_VERSION__=${JSON.stringify(cliVersion)}`,
          '--define',
          '__ORCA_BUN_AOT__=true',
          '--no-compile-autoload-dotenv',
          '--no-compile-autoload-bunfig',
          '--outfile',
          cliBinPath,
          ...externals.flatMap((mod) => ['--external', mod])
        ],
        { cwd: ROOT, stdio: 'inherit' }
      )
    : runBunAotBuild(
        bunExecutable,
        {
          entrypoints: [entryPoint],
          minify: true,
          conditions: ['orca-source'],
          tsconfig: BUN_AOT_TSCONFIG,
          define: {
            __ORCA_CLI_VERSION__: JSON.stringify(cliVersion),
            __ORCA_BUN_AOT__: 'true'
          },
          external: externals,
          compile: {
            outfile: cliBinPath,
            aot: true,
            ...(recordOrder ? { aotRecordOrder: true } : {}),
            ...(useAotOrder ? { aotOrder: orderFilePath } : {}),
            autoloadDotenv: false,
            autoloadBunfig: false,
            ...(supportsNoSource ? { functionSource: false } : {}),
            ...(isMac ? {} : { disallowCodeGenerationFromStrings: 'strict' }),
            ...(supportsTrim ? { trim: { remove: BUN_AOT_CLI_TRIM_REMOVE } } : {})
          }
        },
        ROOT
      )
  if (compileRes.status !== 0) {
    throw new Error(
      `[build-cli-bun-aot] bun build --compile --aot failed with exit code ${compileRes.status ?? 'unknown'}`
    )
  }
  const buildSec = ((performance.now() - buildStart) / 1000).toFixed(1)

  if (!isWindows) {
    chmodSync(cliBinPath, 0o755)
  }
  verifyNativeBinaryFormat(cliBinPath, process.platform, process.arch)

  if (recordOrder) {
    const orderOutDir = join(stageDir, 'orders')
    mkdirSync(orderOutDir, { recursive: true })
    const probes = [
      { name: 'version', args: ['--version'] },
      { name: 'help', args: ['--help'] },
      { name: 'chat-help', args: ['chat', '--help'] }
    ]
    const orderInputs = []
    for (const { name, args } of probes) {
      const orderOut = join(orderOutDir, `${name}.order`)
      orderInputs.push(orderOut)
      const res = spawnSync(cliBinPath, args, {
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, BUN_AOT_ORDER_OUT: orderOut }
      })
      if (res.error || res.status !== 0) {
        throw new Error(
          `[build-cli-bun-aot] --record-order probe \`orca ${args.join(' ')}\` failed: ${res.stderr}`
        )
      }
    }
    const summary = mergePortableAotOrderFiles(orderInputs, orderFilePath)
    console.log(
      `[build-cli-bun-aot] Recorded portable AOT order profile ${orderFilePath} (${summary.lineCount} lines, ${summary.moduleCount} modules, ${summary.functionCount} functions)`
    )
  } else {
    const workerPath = join(outDir, orcadChildOutputFilename(ORCAD_CHILD_ENTRY_POINTS.heavyCommand))
    await buildOrcadChild(ORCAD_CHILD_ENTRY_POINTS.heavyCommand, workerPath)
    writeFileSync(
      join(outDir, 'package.json'),
      `${JSON.stringify({ type: 'commonjs', private: true })}\n`
    )
    const rawBytes = statSync(cliBinPath).size
    const buildHash = createHash('sha256')
      .update(readFileSync(cliBinPath))
      .update(readFileSync(workerPath))
      .digest('hex')
      .slice(0, 16)
    writeFileSync(join(outDir, '.build-hash'), `${buildHash}\n`)
    console.log(
      `[build-cli-bun-aot] Built ${cliBinPath} in ${buildSec}s (${(rawBytes / 1048576).toFixed(1)} MB, trim=${supportsTrim ? 'on' : 'off'}, aotOrder=${useAotOrder ? 'on' : 'off'}, buildHash=${buildHash})`
    )

    if (shouldSmoke) {
      for (const args of [['--help'], ['--version']]) {
        const t0 = performance.now()
        const res = spawnSync(cliBinPath, args, { encoding: 'utf8', timeout: 15_000 })
        const ms = (performance.now() - t0).toFixed(1)
        if (res.status !== 0) {
          throw new Error(
            `[build-cli-bun-aot] Smoke failed for \`orca ${args.join(' ')}\` (exit=${res.status}): ${res.stderr}`
          )
        }
        console.log(`[build-cli-bun-aot] Smoke \`orca ${args.join(' ')}\` OK (${ms}ms)`)
      }
    }
  }
} finally {
  if (stageDir) {
    rmSync(stageDir, { recursive: true, force: true })
  }
}
