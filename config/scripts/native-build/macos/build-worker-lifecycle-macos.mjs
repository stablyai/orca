import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '../../../..')
const native = path.join(root, 'native/worker-lifecycle-macos')
const productSources = ['Protocol.swift', 'Broker.swift', 'MCPClient.swift', 'main.swift']

export function workerLifecycleBuildIdentity() {
  const hash = createHash('sha256')
  for (const source of ['PeerIdentity.c', 'PeerIdentity.h', ...productSources]) {
    hash
      .update(source)
      .update('\0')
      .update(readFileSync(path.join(native, source)))
  }
  return hash.update(readFileSync(import.meta.filename)).digest('hex')
}

export function verifyWorkerLifecycleHelper(destination, targetArch) {
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', destination], { stdio: 'inherit' })
  const arches = execFileSync('/usr/bin/lipo', ['-archs', destination], { encoding: 'utf8' })
    .trim()
    .split(/\s+/)
  if (arches.length > 2 || arches.some((arch) => !['arm64', 'x86_64'].includes(arch))) {
    throw new Error('Unexpected worker lifecycle helper architecture')
  }
  if (targetArch !== undefined && !arches.includes(targetArch === 'x64' ? 'x86_64' : targetArch)) {
    throw new Error(`Worker lifecycle helper is missing the ${targetArch} architecture`)
  }
  for (const arch of arches) {
    const details = spawnSync(
      '/usr/bin/codesign',
      ['--display', '--verbose=4', '--arch', arch, destination],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      }
    )
    const flags = details.stderr?.match(/^CodeDirectory .*\bflags=0x([\da-f]+)/im)
    if (
      details.error ||
      details.status !== 0 ||
      !flags ||
      !(Number.parseInt(flags[1], 16) & 0x10000)
    ) {
      throw new Error('Worker lifecycle helper requires hardened runtime')
    }
    const entitlements = execFileSync(
      '/usr/bin/codesign',
      ['--display', '--arch', arch, '--entitlements', ':-', destination],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim()
    if (entitlements) {
      const value = JSON.parse(
        execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
          input: entitlements,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe']
        })
      )
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).length !== 0
      ) {
        throw new Error('Worker lifecycle helper must have no entitlements')
      }
    }
  }
}

export function signWorkerLifecycleHelper(destination) {
  execFileSync(
    '/usr/bin/codesign',
    [
      '--force',
      '--sign',
      '-',
      '--options',
      'runtime',
      '--identifier',
      'com.stablyai.orca.worker-lifecycle',
      destination
    ],
    { stdio: 'inherit' }
  )
  verifyWorkerLifecycleHelper(destination)
}

export function buildDevWorkerLifecycleHelper(destination) {
  try {
    buildWorkerLifecycleHelper({ output: destination, singleArch: true })
    return true
  } catch (error) {
    rmSync(destination, { force: true })
    console.warn(
      '[orca-dev] worker lifecycle helper unavailable; limited transport stays disabled',
      error
    )
    return false
  }
}

export function signDevBundleWithWorkerLifecycleHelper(appPath, helperReady) {
  const destination = path.join(appPath, 'Contents', 'MacOS', 'orca-worker-lifecycle')
  try {
    execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath])
    if (helperReady) {
      // Deep signing applies one policy to nested code; restore only this helper, then seal the app.
      signWorkerLifecycleHelper(destination)
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', appPath])
      verifyWorkerLifecycleHelper(destination)
    }
  } catch (error) {
    if (helperReady) {
      rmSync(destination, { force: true })
      try {
        execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', appPath])
      } catch {}
    }
    throw error
  }
}

export function buildWorkerLifecycleHelper({
  output,
  singleArch = false,
  protocolTests = false
} = {}) {
  if (process.platform !== 'darwin') {
    return
  }
  const executable = protocolTests ? 'protocol-tests' : 'orca-worker-lifecycle'
  const destination = output ?? path.join(native, '.build/release', executable)
  const arches = singleArch ? [process.arch === 'arm64' ? 'arm64' : 'x86_64'] : ['arm64', 'x86_64']
  const sources = protocolTests ? ['Protocol.swift', 'ProtocolTests.swift'] : productSources
  const temporary = mkdtempSync(path.join(tmpdir(), 'orca-worker-lifecycle-'))
  try {
    const binaries = arches.map((arch) => {
      const object = path.join(temporary, `${arch}.o`)
      const binary = path.join(temporary, `${executable}-${arch}`)
      execFileSync(
        'clang',
        [
          '-arch',
          arch,
          '-mmacosx-version-min=13.4',
          '-std=c11',
          '-Wall',
          '-Wextra',
          '-Werror',
          '-O2',
          '-c',
          path.join(native, 'PeerIdentity.c'),
          '-o',
          object
        ],
        { stdio: 'inherit' }
      )
      execFileSync(
        'swiftc',
        [
          '-target',
          `${arch}-apple-macosx13.4`,
          '-warnings-as-errors',
          '-O',
          '-import-objc-header',
          path.join(native, 'PeerIdentity.h'),
          ...sources.map((source) => path.join(native, source)),
          object,
          '-framework',
          'Security',
          '-framework',
          'CoreFoundation',
          '-lbsm',
          '-o',
          binary
        ],
        { stdio: 'inherit' }
      )
      return binary
    })
    mkdirSync(path.dirname(destination), { recursive: true })
    execFileSync('lipo', ['-create', ...binaries, '-output', destination], { stdio: 'inherit' })
    chmodSync(destination, 0o755)
    signWorkerLifecycleHelper(destination)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const args = process.argv.slice(2)
  if (args.some((arg) => !['--single-arch', '--protocol-tests'].includes(arg))) {
    throw new Error('Expected only --single-arch and/or --protocol-tests')
  }
  buildWorkerLifecycleHelper({
    singleArch: args.includes('--single-arch'),
    protocolTests: args.includes('--protocol-tests')
  })
}
