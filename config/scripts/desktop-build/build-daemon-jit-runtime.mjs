#!/usr/bin/env node
// Compile `orca-daemon-runtime`: only the terminal daemon, with bytecode and Bun's JIT. `--aot` binaries
// have no JIT, which makes xterm's untyped parser 2-3x slower on heavy output.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { constants, zstdCompressSync } from 'node:zlib'
import { verifyNativeBinaryFormat } from '../native-build/native-binary-format.mjs'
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
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const name = `orca-daemon-runtime-${process.platform}-${process.arch}`
  const unpacked = readFileSync(outFile)
  const packed = zstdCompressSync(unpacked, {
    params: { [constants.ZSTD_c_compressionLevel]: 19, [constants.ZSTD_c_checksumFlag]: 1 }
  })
  writeFileSync(join(outDir, `${name}.zst`), packed)
  // The app checks the first line after the download and the second after unpacking.
  writeFileSync(
    join(outDir, `${name}.zst.sha256`),
    `${sha256(packed)}  ${name}.zst\n${sha256(unpacked)}  ${name}\n`
  )
}
console.log(
  `[build-daemon-jit] Built ${outFile} (${(statSync(outFile).size / 1024 / 1024).toFixed(1)}MB)`
)
