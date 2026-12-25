#!/usr/bin/env node
// Compile `orca-daemon-runtime`: only the terminal daemon, with bytecode and Bun's JIT. `--aot` binaries
// have no JIT, which makes xterm's untyped parser 2-3x slower on heavy output.
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { verifyNativeBinaryFormat } from '../native-build/native-binary-format.mjs'
import { BUN_AOT_TYPED_SOURCE_ARGS } from './bun-aot-typed-source.mjs'
import { packDaemonJitAsset } from './daemon-jit-release-asset.mjs'
import { assertMacBunUuid, compileWithBun } from './mac-bun-compiler.mjs'

const ROOT = join(import.meta.dirname, '../../..')
const outDirIndex = process.argv.indexOf('--out-dir')
const outDir = resolve(
  outDirIndex === -1 ? join(ROOT, 'out/desktop-daemon-jit') : process.argv[outDirIndex + 1]
)
const versionIndex = process.argv.indexOf('--app-version')
const appVersion =
  versionIndex === -1
    ? JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
    : process.argv[versionIndex + 1]
const bunExecutable = process.env.ORCAD_BUN_EXECUTABLE || 'bun'
const outFile = join(outDir, `orca-daemon-runtime${process.platform === 'win32' ? '.exe' : ''}`)

function assertSucceeded(command, result) {
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} failed (status=${result.status}): ${result.error?.message ?? result.stderr ?? ''}`
    )
  }
  return result.stdout
}

mkdirSync(outDir, { recursive: true })
const compiled = compileWithBun(
  bunExecutable,
  [
    'build',
    join(ROOT, 'config/scripts/desktop-build/orca-daemon-runtime-bun-entry.ts'),
    '--compile',
    '--minify',
    '--trim',
    '--bytecode',
    '--format=esm',
    ...BUN_AOT_TYPED_SOURCE_ARGS,
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    '--define',
    '__ORCA_BUN_AOT__=true',
    '--define',
    '__ORCA_DAEMON_JIT__=true',
    '--define',
    `__ORCA_DAEMON_VERSION__=${JSON.stringify(appVersion)}`,
    ...['electron', 'node-pty', '@parcel/watcher', 'fsevents', 'cpu-features'].flatMap((name) => [
      '--external',
      name
    ]),
    '--outfile',
    outFile
  ],
  ROOT
)
assertSucceeded(bunExecutable, compiled)
if (process.platform !== 'win32') {
  chmodSync(outFile, 0o755)
}
if (process.platform === 'darwin') {
  assertMacBunUuid(outFile)
}
verifyNativeBinaryFormat(outFile, process.platform, process.arch)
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
if (process.argv.includes('--release-asset')) {
  packDaemonJitAsset(outFile, outDir)
}
console.log(
  `[build-daemon-jit] Built ${outFile} (${(statSync(outFile).size / 1024 / 1024).toFixed(1)}MB)`
)
