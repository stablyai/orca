#!/usr/bin/env node
// Builds native/process-query-macos for one darwin target into
// native/process-query-macos/.build/<target>/orca-process-query.
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MACOS_DEPLOYMENT_TARGET } from '../posix/build-provider-exec.mjs'

export const PROCESS_QUERY_EXECUTABLE = 'orca-process-query'
const SOURCE = 'native/process-query-macos/main.c'
const SCRIPT = 'config/scripts/native-build/macos/build-process-query-macos.mjs'
const WARNINGS = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror']
const MACH_O_CPU_TYPES = { x64: 0x01000007, arm64: 0x0100000c }

function parseProcessQueryTarget(target) {
  const match = /^darwin-(x64|arm64)$/.exec(target ?? '')
  if (!match) {
    throw new Error(`Unsupported macOS process-query target: ${target}`)
  }
  return { arch: match[1] }
}

export function processQueryFingerprint(root, target) {
  const hash = createHash('sha256').update(`${target}\0${MACOS_DEPLOYMENT_TARGET}`)
  for (const file of [SOURCE, SCRIPT]) {
    hash.update('\0').update(readFileSync(join(root, file)))
  }
  return hash.digest('hex')
}

function readMachOCpuType(path) {
  const fd = openSync(path, 'r')
  try {
    const header = Buffer.alloc(8)
    if (readSync(fd, header, 0, 8, 0) !== 8 || header.readUInt32LE(0) !== 0xfeedfacf) {
      return null
    }
    return header.readUInt32LE(4)
  } finally {
    closeSync(fd)
  }
}

function verifyMachO(output, arch) {
  if (readMachOCpuType(output) !== MACH_O_CPU_TYPES[arch]) {
    throw new Error(`${output} is not a thin ${arch} Mach-O executable`)
  }
}

export function buildProcessQueryMacos({
  target = `darwin-${process.arch}`,
  root = resolve(import.meta.dirname, '../../../..'),
  run = spawnSync
} = {}) {
  const { arch } = parseProcessQueryTarget(target)
  const outputDir = join(root, 'native', 'process-query-macos', '.build', target)
  const output = join(outputDir, PROCESS_QUERY_EXECUTABLE)
  const fingerprint = processQueryFingerprint(root, target)
  // Not `.sha256`: a file of that name beside the helper is read as the helper's own checksum.
  const stamp = `${output}.source-stamp`
  // An older checkout wrote one, and may have replaced the helper too.
  if (existsSync(`${output}.sha256`)) {
    rmSync(stamp, { force: true })
    rmSync(`${output}.sha256`, { force: true })
  }
  if (existsSync(output) && existsSync(stamp) && readFileSync(stamp, 'utf8') === fingerprint) {
    verifyMachO(output, arch)
    chmodSync(output, 0o755)
    return output
  }
  mkdirSync(outputDir, { recursive: true })
  rmSync(stamp, { force: true })
  rmSync(output, { force: true })
  const result = run(
    'xcrun',
    [
      'clang',
      '-arch',
      arch === 'x64' ? 'x86_64' : 'arm64',
      `-mmacosx-version-min=${MACOS_DEPLOYMENT_TARGET}`,
      ...WARNINGS,
      '-fstack-protector-strong',
      join(root, SOURCE),
      '-o',
      output
    ],
    { stdio: 'inherit', cwd: root }
  )
  if (result.error) {
    throw new Error('Unable to run xcrun clang to build the macOS process-query helper.', {
      cause: result.error
    })
  }
  if (result.status !== 0) {
    throw new Error('macOS process-query helper compilation failed; see the build output above.')
  }
  chmodSync(output, 0o755)
  verifyMachO(output, arch)
  writeFileSync(stamp, fingerprint)
  return output
}

export function buildHostProcessQueryMacos(root) {
  if (process.platform !== 'darwin') {
    return null
  }
  return buildProcessQueryMacos({ target: `darwin-${process.arch}`, ...(root ? { root } : {}) })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  const targetIndex = argv.indexOf('--target')
  const targets = targetIndex === -1 ? [`darwin-${process.arch}`] : argv[targetIndex + 1].split(',')
  for (const target of targets) {
    buildProcessQueryMacos({ target })
  }
}
