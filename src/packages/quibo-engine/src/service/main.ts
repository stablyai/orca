#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { createServiceManager } from '.'
import { ENV_KEYS } from './env-file'
import { addTimesToLog } from './log-times'
import { servicePaths } from './paths'
import { runService } from './run-service'
import { createShutdown } from './shutdown'

const USAGE = `usage: quibo-engine-service [run|install|uninstall|status]
  [--env-file <path>] [--log-file <path>] [--label <launchd label>]`
const STOP_GRACE_MS = 10_000

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: {
      'env-file': { type: 'string' },
      'log-file': { type: 'string' },
      label: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    },
    allowPositionals: true
  })
  if (values.help || positionals[0] === 'help') {
    console.log(USAGE)
    return
  }
  const command = positionals[0] ?? 'run'
  // DSNs come from the environment, so they never show in the process list.
  const manager = createServiceManager({
    dsn: process.env[ENV_KEYS.dsn],
    centralDsn: process.env[ENV_KEYS.centralDsn],
    settings: Object.fromEntries(
      [ENV_KEYS.host, ENV_KEYS.port, ENV_KEYS.runner].flatMap((key) =>
        process.env[key] ? [[key, process.env[key]]] : []
      )
    ),
    label: values.label,
    envFile: values['env-file'],
    logFile: values['log-file']
  })
  if (command === 'install') {
    await manager.install()
    console.log('Installed. Run agents is off.')
  } else if (command === 'uninstall') {
    await manager.uninstall()
    console.log('Uninstalled. The database and settings are kept.')
  } else if (command === 'status') {
    console.log((await manager.status()).detail)
  } else if (command === 'run') {
    addTimesToLog()
    const service = await runService({
      envFile: values['env-file'] ?? servicePaths().envFile,
      logFile: values['log-file']
    })
    console.log(`Engine listening on ${service.url}, machine ${service.machineId}`)
    const shutdown = createShutdown(() => service.stop(), {
      graceMs: STOP_GRACE_MS,
      exit: (code) => process.exit(code),
      log: (error) => console.error(error)
    })
    process.on('SIGTERM', () => void shutdown())
    process.on('SIGINT', () => void shutdown())
  } else {
    throw new Error(USAGE)
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
