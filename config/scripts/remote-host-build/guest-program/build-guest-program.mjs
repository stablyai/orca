#!/usr/bin/env node
// Compile `orca-guest-helpers` for the Linux libc and CPU this runs on; Bun AOT cannot cross-compile.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import {
  GUEST_HELPERS_ASSET,
  GUEST_HELPERS_PROGRAM,
  GUEST_HELPERS_TARGET,
  guestHelpersIdentity
} from '../../../../src/shared/runtime/guest-program.ts'
import { BUN_AOT_TYPED_SOURCE_ARGS } from '../../desktop-build/bun-aot-typed-source.mjs'
import { packReleaseAsset } from '../../desktop-build/daemon-jit-release-asset.mjs'
import { verifyNativeBinaryFormat } from '../../native-build/native-binary-format.mjs'
import { detectHostLinuxLibc } from '../../orcad-distribution/server-bundle/orcad-bun-host-support.mjs'

const ROOT = join(import.meta.dirname, '../../../..')
const { values } = parseArgs({
  options: {
    'out-dir': { type: 'string', default: join(ROOT, 'out/guest-helpers') },
    'app-version': {
      type: 'string',
      default: JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
    }
  }
})
const libc = detectHostLinuxLibc()
if (`${process.platform}-${process.arch}-${libc}` !== GUEST_HELPERS_TARGET) {
  throw new Error(`Build ${GUEST_HELPERS_PROGRAM} on ${GUEST_HELPERS_TARGET}`)
}
const outDir = resolve(values['out-dir'])
const outFile = join(outDir, GUEST_HELPERS_PROGRAM)

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', ...options })
  if (result.error || result.status !== 0) {
    throw new Error(
      `${command} failed (status=${result.status}): ${result.error?.message ?? result.stderr ?? ''}`
    )
  }
  return result.stdout
}

mkdirSync(outDir, { recursive: true })
run(
  process.env.ORCAD_BUN_EXECUTABLE || 'bun',
  [
    'build',
    join(import.meta.dirname, 'guest-program-bun-entry.ts'),
    '--compile',
    '--minify',
    '--trim',
    '--aot',
    '--format=esm',
    ...BUN_AOT_TYPED_SOURCE_ARGS,
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    '--no-compile-function-source',
    '--define',
    'process.env.NODE_ENV="production"',
    '--define',
    '__ORCA_BUN_AOT__=true',
    '--define',
    `__ORCA_GUEST_HELPERS_VERSION__=${JSON.stringify(values['app-version'])}`,
    // The hook relay's module graph names these but never loads them.
    ...['electron', 'node-pty'].flatMap((name) => ['--external', name]),
    '--outfile',
    outFile
  ],
  { stdio: 'inherit' }
)
verifyNativeBinaryFormat(outFile, process.platform, process.arch, { libc })
const identity = run(outFile, ['--identity'], { timeout: 30_000 }).trim()
if (identity !== guestHelpersIdentity(values['app-version'])) {
  throw new Error(`Built the wrong program: ${identity}`)
}
packReleaseAsset(outFile, outDir, GUEST_HELPERS_ASSET)
const megabytes = (path) => (statSync(path).size / 1024 / 1024).toFixed(1)
console.log(
  `[build-guest-program] Built ${outFile} (${megabytes(outFile)}MB, ${megabytes(join(outDir, `${GUEST_HELPERS_ASSET}.zst`))}MB packed)`
)
