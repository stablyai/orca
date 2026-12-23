import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Pool } from 'pg'

const run = promisify(execFile)
const port = 15439
const user = 'orca_local'

async function prepareCluster(root, cluster, initdb) {
  if (existsSync(cluster)) return
  await mkdir(root, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(join(root, 'initializing-'))
  try {
    await writeFile(join(staging, 'password'), randomBytes(32).toString('hex') + '\n', {
      mode: 0o600
    })
    await run(
      initdb,
      [
        '-D',
        'data',
        '-U',
        user,
        '--no-locale',
        '-E',
        'UTF8',
        '--auth=scram-sha-256',
        '--pwfile=password'
      ],
      { cwd: staging, windowsHide: true }
    )
    await rename(staging, cluster)
  } catch (error) {
    await rm(staging, { recursive: true, force: true })
    throw error
  }
}

// Only the cluster under this launcher's private directory may be started or stopped.
export async function localPostgres(root, { initdb, pg_ctl: pgCtl }) {
  const cluster = resolve(root, 'pg17')
  await prepareCluster(root, cluster, initdb)
  const data = await realpath(join(cluster, 'data'))
  const password = (await readFile(join(cluster, 'password'), 'utf8')).trim()
  const control = (...args) =>
    run(pgCtl, ['-D', data, ...args], { cwd: cluster, windowsHide: true })
  const running = await control('status').then(
    () => true,
    (error) => {
      if (error.code === 3) return false
      throw error
    }
  )
  if (!running) {
    const options = `-h 127.0.0.1 -p ${port}${process.platform === 'win32' ? '' : " -k ''"}`
    await control(
      'start',
      '-w',
      '-t',
      '60',
      '-l',
      join(cluster, 'postgres.log'),
      '-o',
      options
    ).catch((error) => {
      throw new Error(
        `PostgreSQL 启动失败。请检查端口 ${port} 和 ${join(cluster, 'postgres.log')}。${error.message}`
      )
    })
  }

  const pool = new Pool({
    host: '127.0.0.1',
    user,
    database: 'postgres',
    port,
    password,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000
  })
  let owned = !running
  async function close() {
    await pool.end()
    if (owned) await control('stop', '-m', 'fast', '-w')
  }
  try {
    const { rows } = await pool.query('SHOW data_directory')
    if ((await realpath(rows[0].data_directory)) !== data)
      throw new Error('Unexpected PostgreSQL data directory.')
    // Recover a previous launch interrupted before it could shut down this cluster.
    owned = true
    return { pool, close }
  } catch (error) {
    await close()
    throw error
  }
}
