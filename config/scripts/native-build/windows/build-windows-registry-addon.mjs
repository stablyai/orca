#!/usr/bin/env node
// Compile the read-only registry addon for pinned-Node orcad slots, which ship no node_modules package.
// Built in a private copy so the desktop's host addon stays; Windows x64 cross-compiles arm64. Usage: --arch=arm64.
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcessSync } from '@orca/process-host'
import { ORCAD_WINDOWS_REGISTRY_FILENAME } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'

const { PE_MACHINE, describePeMachine, readPeMachine } = createRequire(import.meta.url)(
  './windows-pe-machine.cjs'
)

const ROOT = resolve(import.meta.dirname, '../../..', '..')
// native/windows-registry/index.js REQUIRED_CONTRACT_VERSION; older bindings read unreadable keys as absent.
const WINDOWS_REGISTRY_CONTRACT_VERSION = 2
const SUPPORTED_ARCHES = ['x64', 'arm64']

export function windowsRegistryAddonOutput(root, arch) {
  return join(root, '.build', 'windows-registry', arch, ORCAD_WINDOWS_REGISTRY_FILENAME)
}

/**
 * Lanes that prepare native modules already built the host-arch addon in the package; it is N-API,
 * so the same binary serves the pinned Node. Reuse it when it loads with the current contract.
 */
export function reusePreparedWindowsRegistryAddon(
  arch,
  output,
  { root = ROOT, platform = process.platform, hostArch = process.arch, run = runProcessSync } = {}
) {
  if (platform !== 'win32' || arch !== hostArch) {
    return false
  }
  const candidate = resolve(
    root,
    'native/windows-registry/build/Release/orca_windows_registry.node'
  )
  try {
    if (readPeMachine(candidate) !== PE_MACHINE[arch]) {
      return false
    }
    const probe = run({
      program: process.execPath,
      args: [
        '-e',
        `const a = require(${JSON.stringify(candidate)});` +
          `if (a.contractVersion !== ${WINDOWS_REGISTRY_CONTRACT_VERSION} || typeof a.getKey !== 'function') process.exit(2);` +
          `process.stdout.write('windows-registry-ready');`
      ],
      cwd: root,
      timeoutMs: 30_000
    })
    if (probe.code !== 0 || probe.timedOut || probe.stdout !== 'windows-registry-ready') {
      return false
    }
  } catch {
    return false
  }
  mkdirSync(resolve(output, '..'), { recursive: true })
  copyFileSync(candidate, output)
  console.log(`[windows-registry] reused prepared ${arch} -> ${output}`)
  return true
}

export function buildWindowsRegistryAddon(
  arch,
  output = windowsRegistryAddonOutput(ROOT, arch),
  { root = ROOT, run = runProcessSync } = {}
) {
  if (!SUPPORTED_ARCHES.includes(arch)) {
    throw new Error(`--arch must be one of ${SUPPORTED_ARCHES.join(', ')}; got ${arch}`)
  }
  if (process.platform !== 'win32') {
    throw new Error(
      `The Windows registry addon only builds on Windows; running on ${process.platform}.`
    )
  }
  if (reusePreparedWindowsRegistryAddon(arch, output, { root, run })) {
    return output
  }
  // Inside the repo so binding.gyp's `require('node-addon-api')` resolves from root node_modules.
  const workDir = join(root, '.build', 'windows-registry', arch, 'gyp')
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  copyFileSync(join(root, 'native/windows-registry/binding.gyp'), join(workDir, 'binding.gyp'))
  cpSync(join(root, 'native/windows-registry/src'), join(workDir, 'src'), { recursive: true })
  const result = run({
    program: process.execPath,
    args: [
      join(root, 'node_modules', 'node-gyp', 'bin', 'node-gyp.js'),
      'rebuild',
      `--arch=${arch}`
    ],
    cwd: workDir,
    stdio: 'inherit',
    timeoutMs: null
  })
  if (result.code !== 0) {
    throw new Error(`node-gyp failed for ${arch} with exit ${result.code}`)
  }
  const built = join(workDir, 'build', 'Release', 'orca_windows_registry.node')
  if (!existsSync(built)) {
    throw new Error(`node-gyp reported success but ${built} is missing.`)
  }
  // Why check the artifact: node-gyp can ignore --arch, and a host could not load the result.
  const machine = readPeMachine(built)
  if (machine !== PE_MACHINE[arch]) {
    throw new Error(`Built binary is ${describePeMachine(machine)}, expected ${arch}.`)
  }
  mkdirSync(resolve(output, '..'), { recursive: true })
  copyFileSync(built, output)
  console.log(`[windows-registry] ${arch} -> ${output}`)
  return output
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const arch =
      process.argv.find((arg) => arg.startsWith('--arch='))?.slice('--arch='.length) ?? process.arch
    buildWindowsRegistryAddon(arch)
  } catch (error) {
    console.error(`[windows-registry] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
