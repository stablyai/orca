#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runProcessSync } from '@orca/process-host'
import { linuxNativeToolchainImage } from './linux/build-wayland-clipboard.mjs'
import glibcVerification from './linux/verify-linux-glibc-floor.cjs'
import { MACOS_DEPLOYMENT_TARGET } from './posix/build-provider-exec.mjs'

const LINUX_HARDENING = [
  '-fstack-protector-strong',
  '-D_FORTIFY_SOURCE=2',
  '-fPIE',
  '-pie',
  '-Wl,-z,relro,-z,now'
]
const LINUX_STATIC_HARDENING = [
  ...LINUX_HARDENING.filter((flag) => flag !== '-fPIE' && flag !== '-pie'),
  '-static'
]

// Server slots run on glibc 2.28; a newer build host must link statically to stay loadable there.
function exceedsServerGlibcFloor() {
  const version = process.report?.getReport()?.header?.glibcVersionRuntime
  const [major, minor] = typeof version === 'string' ? version.split('.').map(Number) : []
  return major > 2 || (major === 2 && minor > 28)
}

export function desktopWorktreeCowCloneFingerprint(root, arch) {
  const hash = createHash('sha256').update(arch)
  for (const file of [
    'native/worktree-cow-clone/main.c',
    'native/wayland-clipboard/Dockerfile',
    'config/scripts/native-build/build-worktree-cow-clone.mjs'
  ]) {
    hash.update('\0').update(readFileSync(join(root, file)))
  }
  return hash.digest('hex')
}

function reuseDesktopBuild(output, arch, stamp, fingerprint) {
  if (!existsSync(output) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== fingerprint) {
    return false
  }
  const outputDir = dirname(output)
  if (
    !glibcVerification.collectNativeBinaries(outputDir).includes(output) ||
    glibcVerification.findArchViolation(output, arch, outputDir)
  ) {
    return false
  }
  glibcVerification.verifyLinuxGlibcFloor(outputDir, { targetArch: arch })
  return true
}

export function buildWorktreeCowClone(
  output,
  arch = process.arch,
  { glibcFloor = false, run = runProcessSync } = {}
) {
  if (process.platform !== 'darwin' && process.platform !== 'linux') {
    return null
  }
  const root = resolve(import.meta.dirname, '../../..')
  mkdirSync(dirname(output), { recursive: true })
  const source = resolve(root, 'native/worktree-cow-clone/main.c')
  const linux = process.platform === 'linux'

  if (linux && glibcFloor === 'desktop') {
    const stamp = `${output}.sha256`
    const fingerprint = desktopWorktreeCowCloneFingerprint(root, arch)
    if (reuseDesktopBuild(output, arch, stamp, fingerprint)) {
      return output
    }
    rmSync(stamp, { force: true })
    const docker = (args) => {
      const result = run({ program: 'docker', args, cwd: root, timeoutMs: 300000 })
      if (result.code !== 0) {
        throw new Error(`worktree-cow-clone floor build failed: ${result.stderr}${result.stdout}`)
      }
    }
    const image = linuxNativeToolchainImage(root, docker)
    docker([
      'run',
      '--rm',
      '--user',
      `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
      '-v',
      `${dirname(source)}:/source:ro`,
      '-v',
      `${resolve(dirname(output))}:/output`,
      image,
      'sh',
      '-ec',
      'case "$1" in x64) compiler=x86_64-linux-gnu-gcc;; arm64) compiler=aarch64-linux-gnu-gcc;; *) exit 2;; esac; "$compiler" -O2 -std=c11 -Wall -Wextra -Werror -pthread -fstack-protector-strong -D_FORTIFY_SOURCE=2 -fPIE -pie -Wl,-z,relro,-z,now /source/main.c -o "/output/$2"',
      'build',
      arch,
      basename(output)
    ])
    writeFileSync(stamp, fingerprint)
    return output
  }

  if (linux && glibcFloor === 'server' && arch !== process.arch) {
    throw new Error('worktree-cow-clone needs a target-native Linux builder')
  }
  const linuxHardening =
    glibcFloor === 'server' && exceedsServerGlibcFloor() ? LINUX_STATIC_HARDENING : LINUX_HARDENING
  const args = [
    '-O2',
    '-std=c11',
    '-Wall',
    '-Wextra',
    '-Werror',
    '-pthread',
    ...(linux ? linuxHardening : []),
    ...(process.platform === 'darwin'
      ? [
          '-arch',
          arch === 'x64' ? 'x86_64' : arch,
          `-mmacosx-version-min=${MACOS_DEPLOYMENT_TARGET}`
        ]
      : []),
    source,
    '-o',
    output
  ]
  const result = run({
    program: 'cc',
    args,
    cwd: root,
    timeoutMs: 120000
  })
  if (result.code !== 0) {
    throw new Error(`worktree-cow-clone build failed: ${result.stderr}${result.stdout}`)
  }
  return output
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--desktop-linux')) {
    buildWorktreeCowClone(
      resolve('native/worktree-cow-clone/.build', process.arch, 'orca-worktree-cow-clone'),
      process.arch,
      { glibcFloor: 'desktop' }
    )
  } else {
    buildWorktreeCowClone(resolve('native/worktree-cow-clone/.build', 'orca-worktree-cow-clone'))
  }
}
