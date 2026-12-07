'use strict'

const { existsSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')
const { macCommandPrefixForArch } = require('./verify-packaged-daemon-entry.cjs')

const RUST_TERMINAL_HOST_VERSION_RE = /^orca-terminal-host \d+\.\d+\.\d+/

function commandPrefixForTarget(
  platform,
  arch,
  run = spawnSync,
  hostPlatform = process.platform,
  hostArch = process.arch
) {
  if (platform === 'darwin' && hostPlatform === 'darwin') {
    return macCommandPrefixForArch(arch, run)
  }
  if (platform === hostPlatform && arch === hostArch) {
    return []
  }
  return null
}

/**
 * Smoke-tests the packaged Rust `orca-terminal-host` binary (`Resources/bin/orca-terminal-host[.exe]`)
 * by invoking `--version` (after signing on macOS so hardened runtime / code signature are exercised).
 */
function verifyPackagedRustTerminalHostBoots(
  resourcesDir,
  {
    platform = process.platform,
    arch = process.arch,
    required = false,
    run = spawnSync,
    hostPlatform = process.platform,
    hostArch = process.arch
  } = {}
) {
  const binaryPath = join(
    resourcesDir,
    'bin',
    platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
  )
  if (!existsSync(binaryPath)) {
    throw new Error(
      `[verify-packaged-rust-terminal-host] missing packaged binary at ${binaryPath}`
    )
  }
  const prefix = commandPrefixForTarget(platform, arch, run, hostPlatform, hostArch)
  if (!prefix) {
    const message = `orca-terminal-host smoke check on ${platform}/${arch} cannot run on this ${hostPlatform}/${hostArch} host`
    if (required) {
      throw new Error(`[verify-packaged-rust-terminal-host] ${message}`)
    }
    console.log(`[verify-packaged-rust-terminal-host] skipped ${message}`)
    return
  }
  const cmd = [...prefix, binaryPath, '--version']
  const result = run(cmd[0], cmd.slice(1), { encoding: 'utf8', timeout: 10_000 })
  if (result.error) {
    throw new Error(
      `[verify-packaged-rust-terminal-host] could not launch ${binaryPath}: ${result.error.message}`
    )
  }
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim()
    throw new Error(
      `[verify-packaged-rust-terminal-host] ${binaryPath} --version exited with status ${result.status ?? 'null'}${stderr ? `: ${stderr}` : ''}`
    )
  }
  const stdout = (result.stdout || '').trim()
  if (!RUST_TERMINAL_HOST_VERSION_RE.test(stdout)) {
    throw new Error(
      `[verify-packaged-rust-terminal-host] unexpected --version output from ${binaryPath}: ${JSON.stringify(stdout)}`
    )
  }
  console.log(`[verify-packaged-rust-terminal-host] OK — ${platform}/${arch} ${stdout}`)
}

module.exports = {
  verifyPackagedRustTerminalHostBoots
}
