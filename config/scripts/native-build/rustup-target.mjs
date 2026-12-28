import { spawnSync } from 'node:child_process'

/**
 * Makes sure a rustup-managed toolchain has the standard library for `target`.
 * Returns false when rustup is unavailable or the install fails, so callers keep
 * their existing cargo-failure handling instead of throwing here.
 * Pass the crate directory as `cwd` so rustup resolves the same toolchain cargo will.
 */
export function ensureRustupTarget(target, { cwd, spawn = spawnSync } = {}) {
  const installed = spawn('rustup', ['target', 'list', '--installed'], { cwd, encoding: 'utf8' })
  if (installed.status !== 0) {
    return false
  }
  if (
    installed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .includes(target)
  ) {
    return true
  }
  return spawn('rustup', ['target', 'add', target], { cwd, stdio: 'inherit' }).status === 0
}
