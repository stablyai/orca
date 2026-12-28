#!/usr/bin/env node
// Compile a standalone Bun AOT `orca` CLI executable with `--aot --trim --no-compile-function-source`
// so CLI invocations start in ~20ms (~22 MB RSS) without booting Electron via ELECTRON_RUN_AS_NODE.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import {
  buildOrcadChild,
  ORCAD_CHILD_ENTRY_POINTS,
  ORCAD_EXTERNAL_MODULES,
  orcadChildOutputFilename
} from '../orcad-distribution/server-bundle/orcad-entry-build.mjs'
import { BUN_AOT_TYPED_SOURCE_ARGS } from '../desktop-build/bun-aot-typed-source.mjs'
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
const isWindows = process.platform === 'win32'
const exeSuffix = isWindows ? '.exe' : ''
const cliBinPath = join(outDir, `orca${exeSuffix}`)

const helpRes = spawnSync(bunExecutable, ['build', '--help'], { cwd: ROOT, encoding: 'utf8' })
const helpText = `${helpRes.stdout ?? ''}\n${helpRes.stderr ?? ''}`
if (helpRes.status !== 0 || !helpText.includes('--aot')) {
  throw new Error(
    `[build-cli-bun-aot] ${bunExecutable} does not support --aot; install Bun canary or set ORCAD_BUN_EXECUTABLE.`
  )
}
const supportsTrim = helpText.includes('--trim')
const supportsNoSource = helpText.includes('--no-compile-function-source')

mkdirSync(outDir, { recursive: true })

const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const externals = [...ORCAD_EXTERNAL_MODULES, 'cpu-features']
const bunArgs = [
  'build',
  join(ROOT, 'src', 'cli', 'index.ts'),
  '--compile',
  '--minify',
  '--aot',
  ...BUN_AOT_TYPED_SOURCE_ARGS,
  '--aot-allow-code-from-disk',
  ...(supportsTrim ? ['--trim'] : []),
  ...(supportsNoSource ? ['--no-compile-function-source'] : []),
  ...(explainKind ? [`--explain=${explainKind}`] : []),
  '--define',
  `__ORCA_CLI_VERSION__=${JSON.stringify(cliVersion)}`,
  '--define',
  '__ORCA_BUN_AOT__=true',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-bunfig',
  '--outfile',
  cliBinPath,
  ...externals.flatMap((mod) => ['--external', mod])
]

const buildStart = performance.now()
const compileRes = spawnSync(bunExecutable, bunArgs, { cwd: ROOT, stdio: 'inherit' })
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
  `[build-cli-bun-aot] Built ${cliBinPath} in ${buildSec}s (${(rawBytes / 1048576).toFixed(1)} MB, trim=${supportsTrim ? 'on' : 'off'}, buildHash=${buildHash})`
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
