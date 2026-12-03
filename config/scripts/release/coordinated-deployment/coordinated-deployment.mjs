#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  createDesktopAdapter,
  createServerAdapter,
  isReleaseVersion,
  validateDeploymentConfig
} from './deployment-adapters.mjs'

const USAGE =
  'Usage: node coordinated-deployment.mjs <prepare|cutover> <config.json> <deployment-id> <version>'

async function syncDirectory(path) {
  const directory = await open(path, 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

async function checkpoint(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(`${JSON.stringify(value, null, 2)}\n`)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, path)
    await syncDirectory(dirname(path))
  } finally {
    await rm(temporary, { force: true })
  }
}

async function requireRehearsals(path, record, target) {
  const evidence = JSON.parse(await readFile(path, 'utf8'))
  const successful = new Set(
    (Array.isArray(evidence) ? evidence : [])
      .filter(
        (run) =>
          typeof run?.id === 'string' &&
          run.id.trim() !== '' &&
          run.isolated === true &&
          run.passed === true &&
          run.target === target &&
          run.version === record.version &&
          run.desktopFrom === record.desktop.currentVersion &&
          run.serverFrom === record.server.currentVersion &&
          run.desktopSha256 === record.desktop.sha256 &&
          run.serverSha256 === record.server.sha256
      )
      .map((run) => run.id.trim())
  )
  if (successful.size < 2) {
    throw new Error(
      'Two distinct successful isolated rehearsals matching both artifacts are required'
    )
  }
}

async function main(args) {
  const [operation, configPath, id, version] = args
  if (
    args.length !== 4 ||
    !['prepare', 'cutover'].includes(operation) ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) ||
    !isReleaseVersion(version)
  ) {
    throw new Error(USAGE)
  }
  if (!['linux', 'darwin'].includes(process.platform)) {
    throw new Error('The deployment journal currently requires a Linux or macOS controller')
  }
  const configBytes = await readFile(configPath)
  const config = JSON.parse(configBytes)
  validateDeploymentConfig(config, version)
  const configHash = createHash('sha256').update(configBytes).digest('hex')
  const directory = join(config.stateDirectory, `deployment-${id}`)
  const path = join(directory, 'state.json')
  const lock = join(config.stateDirectory, 'deployment.lock')
  const context = { id, version, directory }
  const desktop = createDesktopAdapter(config.desktop, context)
  const server = createServerAdapter(config.server, context)
  await mkdir(config.stateDirectory, { recursive: true, mode: 0o700 })
  try {
    await mkdir(lock, { mode: 0o700 })
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error(`Deployment lock is held at ${lock}; do not retry until reconciled`)
    }
    throw error
  }
  let retainLock = false
  try {
    if (operation === 'prepare') {
      await mkdir(directory, { mode: 0o700 })
      const preparedDesktop = await desktop.prepare()
      const preparedServer = await server.prepare()
      await checkpoint(path, {
        id,
        version,
        configHash,
        phase: 'prepared',
        desktop: preparedDesktop,
        server: preparedServer
      })
      await syncDirectory(config.stateDirectory)
      console.log(`Prepared ${version} on both machines: ${path}`)
      return
    }

    const record = JSON.parse(await readFile(path, 'utf8'))
    if (
      record?.phase !== 'prepared' ||
      record.id !== id ||
      record.version !== version ||
      record.configHash !== configHash
    ) {
      throw new Error(`Cutover requires a matching prepared deployment: ${path}`)
    }
    await requireRehearsals(config.rehearsals, record, config.server.target)
    for (const [role, adapter] of Object.entries({ desktop, server })) {
      const current = await adapter.revalidate()
      if (
        current.currentVersion !== record[role].currentVersion ||
        current.sha256 !== record[role].sha256
      ) {
        throw new Error(`${role} release or artifact changed since prepare`)
      }
    }
    const advance = async (phase) => {
      await checkpoint(path, { ...record, phase })
      console.log(`${phase}: ${path}`)
    }
    retainLock = true
    await syncDirectory(config.stateDirectory)
    await advance('server-outcome-unknown')
    await server.cutover(record.server.currentVersion)
    await advance('server-verified-desktop-outcome-unknown')
    await desktop.cutover(record.desktop.currentVersion)
    await advance('complete')
    retainLock = false
    console.log(`Both machines verified on ${version}`)
  } finally {
    if (retainLock) {
      console.error(`Deployment stopped with possible live changes. Keep ${lock}; inspect ${path}.`)
    } else {
      await rmdir(lock)
    }
  }
}

try {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') {
    console.log(USAGE)
  } else {
    await main(args)
  }
} catch (error) {
  console.error(`Deployment refused: ${error.message}`)
  process.exitCode = 1
}
