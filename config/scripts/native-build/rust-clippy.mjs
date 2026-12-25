#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
// rustup finds native/rust-toolchain.toml from the working directory.
const nativeRoot = join(root, 'native')
const { version: appVersion } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const cargoEnv = {
  ...process.env,
  ORCA_HOOK_BUILD_VERSION: process.env.ORCA_HOOK_BUILD_VERSION ?? appVersion,
  ORCA_LAUNCHER_VERSION: process.env.ORCA_LAUNCHER_VERSION ?? appVersion
}
const args = new Set(process.argv.slice(2))
const runTests = args.has('--test')
const requireToolchain = args.has('--require-toolchain')

function discoverRustCrates(repoRoot) {
  const nativeDir = join(repoRoot, 'native')
  if (!existsSync(nativeDir)) {
    return []
  }
  return readdirSync(nativeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      manifestPath: join(nativeDir, entry.name, 'Cargo.toml')
    }))
    .filter((crate) => existsSync(crate.manifestPath))
    .sort((a, b) => a.name.localeCompare(b.name))
}

function isCrateSupportedOnHost(name) {
  if (name.startsWith('windows-') && process.platform !== 'win32') {
    return false
  }
  return true
}

function runCargo(cargoArgs, label) {
  const result = spawnSync('cargo', cargoArgs, {
    cwd: nativeRoot,
    env: cargoEnv,
    stdio: 'inherit'
  })
  if (result.error) {
    throw new Error(`Failed to invoke cargo (${label}): ${result.error.message}`)
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

const clippyCheck = spawnSync('cargo', ['clippy', '--version'], {
  cwd: nativeRoot,
  stdio: 'ignore'
})
if (clippyCheck.status !== 0) {
  const message =
    'cargo-clippy is not installed. Install Rust + clippy (`rustup component add clippy`) and retry.'
  if (requireToolchain) {
    console.error(`[rust-clippy] ${message}`)
    process.exit(1)
  }
  console.warn(`[rust-clippy] ${message}`)
  process.exit(0)
}

const crates = discoverRustCrates(root).filter((crate) => isCrateSupportedOnHost(crate.name))
if (crates.length === 0) {
  console.log('[rust-clippy] No host-compatible Rust crates found under native/.')
  process.exit(0)
}

for (const crate of crates) {
  console.log(`[rust-clippy] clippy ${crate.name}`)
  runCargo(
    [
      'clippy',
      '--manifest-path',
      crate.manifestPath,
      '--all-targets',
      '--locked',
      '--',
      '-D',
      'warnings'
    ],
    `clippy ${crate.name}`
  )
  if (runTests) {
    console.log(`[rust-clippy] test ${crate.name}`)
    runCargo(['test', '--manifest-path', crate.manifestPath, '--locked'], `test ${crate.name}`)
  }
}
