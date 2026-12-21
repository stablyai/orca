#!/usr/bin/env node
// Drops engine test databases on the server at QUIBO_ENGINE_TEST_DSN.
// Usage: node scripts/drop-test-databases.cjs [--dry-run] [--prefix=quibo_test_<run>_] [--force]
// Without --force, a database someone is connected to is kept: another test run may be using it.
'use strict'
const { Client } = require('pg')

const BASE_PREFIX = 'quibo_test_'

function parseArgs(argv) {
  const options = { dryRun: false, force: false, prefix: BASE_PREFIX }
  for (const arg of argv) {
    if (arg === '--dry-run') {
      options.dryRun = true
    } else if (arg === '--force') {
      options.force = true
    } else if (arg.startsWith('--prefix=')) {
      options.prefix = arg.slice('--prefix='.length)
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  if (!options.prefix.startsWith(BASE_PREFIX)) {
    throw new Error(`--prefix must start with ${BASE_PREFIX}`)
  }
  return options
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const dsn = process.env.QUIBO_ENGINE_TEST_DSN
  if (!dsn) {
    throw new Error('Set QUIBO_ENGINE_TEST_DSN to an admin postgres:// URL')
  }
  const client = new Client({ connectionString: dsn })
  await client.connect()
  try {
    const { rows } = await client.query(
      `SELECT d.datname, count(a.pid)::int AS connections
         FROM pg_database d LEFT JOIN pg_stat_activity a ON a.datid = d.oid
        WHERE starts_with(d.datname, $1)
        GROUP BY d.datname ORDER BY d.datname`,
      [options.prefix]
    )
    let dropped = 0
    for (const { datname, connections } of rows) {
      if (connections > 0 && !options.force) {
        console.log(`kept ${datname}: ${connections} connection(s)`)
        continue
      }
      if (!options.dryRun) {
        await client.query(`DROP DATABASE IF EXISTS "${datname.replace(/"/g, '""')}" WITH (FORCE)`)
      }
      dropped += 1
      console.log(`${options.dryRun ? 'would drop' : 'dropped'} ${datname}`)
    }
    console.log(`${options.dryRun ? 'Would drop' : 'Dropped'} ${dropped} of ${rows.length}.`)
  } finally {
    await client.end()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
