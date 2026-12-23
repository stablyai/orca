import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  assertMacExecutableUuid,
  giveMacExecutableUniqueUuid
} from '../desktop-distribution/macos/macos-executable-uuid.cjs'

const APP_ID = 'com.stablyai.orca'
const APP_NAME = 'Orca'

/** Bun ties compiled code to its own LC_UUID, so the compiler must already carry Orca's (#21988). */
export function stageMacBunAotCompiler(bunExecutable, directory) {
  const resolved = spawnSync(bunExecutable, ['-p', 'process.execPath'], {
    cwd: directory,
    encoding: 'utf8'
  })
  if (resolved.error || resolved.status !== 0) {
    throw new Error(`Cannot locate ${bunExecutable}: ${resolved.error?.message ?? resolved.stderr}`)
  }
  const compiler = join(directory, 'bun')
  copyFileSync(resolved.stdout.trim(), compiler)
  chmodSync(compiler, 0o755)
  giveMacExecutableUniqueUuid(compiler, APP_ID, APP_NAME)
  return compiler
}

export function assertMacBunAotUuid(executable) {
  assertMacExecutableUuid(executable, APP_ID, APP_NAME)
}
