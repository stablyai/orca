import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertMacExecutableUuid,
  giveMacExecutableUniqueUuid
} from '../desktop-distribution/macos/macos-executable-uuid.cjs'

const APP_ID = 'com.stablyai.orca'
const APP_NAME = 'Orca'

/** Bun ties compiled bytecode to its own LC_UUID, so the compiler must already carry Orca's (#21988). */
function stageMacBunCompiler(bunExecutable, directory, cwd, uuidName) {
  const resolved = spawnSync(bunExecutable, ['-p', 'process.execPath'], {
    cwd,
    encoding: 'utf8'
  })
  if (resolved.error || resolved.status !== 0) {
    throw new Error(`Cannot locate ${bunExecutable}: ${resolved.error?.message ?? resolved.stderr}`)
  }
  const compiler = join(directory, 'bun')
  copyFileSync(resolved.stdout.trim(), compiler)
  chmodSync(compiler, 0o755)
  giveMacExecutableUniqueUuid(compiler, APP_ID, uuidName)
  return compiler
}

export function compileWithBun(bunExecutable, args, cwd, uuidName = APP_NAME) {
  const compile = (compiler) =>
    // The server takes 3 to over 5 minutes on an Intel runner.
    spawnSync(compiler, args, { cwd, stdio: 'inherit', timeout: 900_000 })
  if (process.platform !== 'darwin') {
    return compile(bunExecutable)
  }
  const directory = mkdtempSync(join(tmpdir(), 'orca-bun-compiler-'))
  try {
    return compile(stageMacBunCompiler(bunExecutable, directory, cwd, uuidName))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export function assertMacBunUuid(executable, uuidName = APP_NAME) {
  assertMacExecutableUuid(executable, APP_ID, uuidName)
}
