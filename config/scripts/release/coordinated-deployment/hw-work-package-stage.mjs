#!/usr/bin/env node
import { constants } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from '@orca/process-host'
import { sha256File } from './deployment-adapters.mjs'

const USAGE =
  'Usage: node hw-work-package-stage.mjs <prepare|revalidate|stage-slot> <private-stage-directory> <version> <archive-sha256> [source.deb for prepare | server-sha256 for stage-slot]'
const SERVER = 'opt/Orca/resources/orcad-template/orcad-server.js'
const MARKER = '.orca-ide-ok'
const SHA256 = /^[0-9a-f]{64}$/
const ARCHIVE_READER = fileURLToPath(new URL('./hw-work-archive-server-digest.py', import.meta.url))

async function output(program, args, timeoutMs = 30_000) {
  const result = await runProcess({
    program,
    args,
    timeoutMs,
    maxOutputBytes: 8_192,
    killOnOutputLimit: true,
    terminationBarrier: true
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error(`${program} could not verify the Debian package`)
  }
  return result.stdout.trim()
}

async function verifySlotTree(slot, serverSha256) {
  const root = await lstat(slot)
  if (!root.isDirectory() || root.uid !== process.getuid() || (root.mode & 0o077) !== 0) {
    throw new Error('Invalid private slot directory')
  }
  for (const name of [SERVER, 'opt/Orca/orca-ide', 'opt/Orca/resources/bin/orca-ide']) {
    const path = join(slot, name)
    const info = await lstat(path)
    if (
      !info.isFile() ||
      (await realpath(path)) !== path ||
      (name === SERVER ? (await sha256File(path)) !== serverSha256 : (info.mode & 0o100) === 0)
    ) {
      throw new Error(`Invalid extracted slot file: ${name}`)
    }
  }
}

async function exists(path) {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

async function stageSlot(directory, { archive, version, architecture, sha256, serverSha256 }) {
  const slot = join(directory, `slot-${version}-${architecture}-${sha256}`)
  const marker = `version=${version}\nsha256=${sha256}\nserver_sha256=${serverSha256}\n`
  if (!(await exists(slot))) {
    const temporary = await mkdtemp(join(directory, '.slot-'))
    try {
      await output('/usr/bin/python3', ['-I', ARCHIVE_READER, archive, temporary], 90_000)
      await verifySlotTree(temporary, serverSha256)
      const temporaryMarker = join(temporary, MARKER)
      await writeFile(temporaryMarker, marker, { flag: 'wx', mode: 0o600 })
      await sync(temporaryMarker)
      await sync(temporary)
      await output('/usr/bin/mv', ['--no-clobber', '--no-target-directory', '--', temporary, slot])
      await sync(directory)
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
  await verifySlotTree(slot, serverSha256)
  const markerPath = join(slot, MARKER)
  const info = await lstat(markerPath)
  if (
    !info.isFile() ||
    info.size !== marker.length ||
    (await readFile(markerPath, 'utf8')) !== marker
  ) {
    throw new Error('Existing slot marker does not match the verified archive')
  }
  return slot
}

async function verifyPackage(path, version, sha256, architecture) {
  if (!(await lstat(path)).isFile() || (await sha256File(path)) !== sha256) {
    throw new Error('Staged archive does not match the pinned SHA-256')
  }
  const fields = await output('/usr/bin/dpkg-deb', [
    '--show',
    '--showformat=${Package}\\n${Version}\\n${Architecture}\\n',
    path
  ])
  if (fields !== `orca-ide\n${version}\n${architecture}`) {
    throw new Error(
      'Archive does not contain the expected orca-ide package, version and architecture'
    )
  }
  const serverSha256 = await output('/usr/bin/python3', ['-I', ARCHIVE_READER, path], 90_000)
  if (!SHA256.test(serverSha256)) {
    throw new Error('Archive server entry point did not return a valid SHA-256')
  }
  return serverSha256
}

async function sync(path) {
  const file = await open(path, 'r')
  try {
    await file.sync()
  } finally {
    await file.close()
  }
}

async function main(args) {
  const [operation, requestedDirectory, version, sha256, operand] = args
  if (
    !['prepare', 'revalidate', 'stage-slot'].includes(operation) ||
    args.length !== (operation === 'revalidate' ? 4 : 5) ||
    !isAbsolute(requestedDirectory) ||
    (operation === 'prepare' && !isAbsolute(operand)) ||
    (operation === 'stage-slot' && !SHA256.test(operand)) ||
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
    !SHA256.test(sha256)
  ) {
    throw new Error(USAGE)
  }
  if (process.platform !== 'linux') {
    throw new Error('HW-work package staging requires Debian-compatible Linux')
  }
  const directory = await realpath(requestedDirectory)
  const info = await lstat(directory)
  const fromLive = relative('/opt/orca-ide', directory)
  if (
    !info.isDirectory() ||
    info.uid !== process.getuid() ||
    (info.mode & 0o077) !== 0 ||
    (fromLive !== '..' && !fromLive.startsWith('../'))
  ) {
    throw new Error('Use an owner-only staging directory outside /opt/orca-ide')
  }

  const architecture = await output('/usr/bin/dpkg', ['--print-architecture'])
  if (!['amd64', 'arm64'].includes(architecture)) {
    throw new Error('Unsupported Orca Debian package architecture')
  }
  const archive = join(directory, `orca-ide-${version}-${architecture}-${sha256}.deb`)
  if (operation === 'prepare') {
    const temporaryDirectory = await mkdtemp(join(directory, '.incoming-'))
    try {
      const copy = join(temporaryDirectory, 'candidate.deb')
      await copyFile(operand, copy, constants.COPYFILE_EXCL)
      await verifyPackage(copy, version, sha256, architecture)
      await sync(copy)
      try {
        await link(copy, archive)
      } catch (error) {
        if (error.code !== 'EEXIST') {
          throw error
        }
      }
      await sync(directory)
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true })
    }
  }
  const serverSha256 = await verifyPackage(archive, version, sha256, architecture)
  const receipt = { archive, version, architecture, sha256, serverSha256 }
  if (operation === 'stage-slot') {
    if (operand !== serverSha256) {
      throw new Error('Packaged server does not match the pinned SHA-256')
    }
    receipt.slot = await stageSlot(directory, receipt)
  }
  console.log(JSON.stringify(receipt))
}

try {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') {
    console.log(USAGE)
  } else {
    await main(args)
  }
} catch (error) {
  console.error(`HW-work package staging refused: ${error.message}`)
  process.exitCode = 1
}
