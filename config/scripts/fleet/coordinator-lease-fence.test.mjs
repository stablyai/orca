import { spawn } from 'node:child_process'
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const WRAPPER = resolve('resources/fleet/coordinator-chart/files/ha/orca-replica.sh')
const EPOCH = 2

async function until(check) {
  for (;;) {
    if (await check()) {
      return
    }
    await new Promise((r) => setTimeout(r, 50))
  }
}

const exists = (path) =>
  access(path).then(
    () => true,
    () => false
  )

async function startReplica(run, leaseDeadline) {
  const fakeOrca = join(run, 'fake-orca.sh')
  await writeFile(fakeOrca, `touch "${run}/started"\nexec sleep 60\n`)
  await writeFile(join(run, 'go.json'), JSON.stringify({ epoch: EPOCH }))
  await writeFile(
    join(run, 'lease.json'),
    JSON.stringify({ epoch: EPOCH, renewDeadlineUnixMs: leaseDeadline })
  )
  const child = spawn('/bin/sh', [WRAPPER], {
    env: { ...process.env, ORCA_HA_RUN_DIR: run, ORCA_HA_ORCA_COMMAND: `/bin/sh ${fakeOrca}` },
    stdio: 'ignore'
  })
  const exited = new Promise((done) => child.once('exit', (code) => done(code)))
  return { child, exited }
}

// The wrapper is POSIX sh; Windows never runs the coordinator chart.
describe.skipIf(process.platform === 'win32')('HA orca container lease fence', () => {
  const dirs = []
  const children = []
  afterEach(async () => {
    children.splice(0).forEach((c) => c.kill('SIGKILL'))
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('kills orca once the supervisor revokes the lease', { timeout: 20_000 }, async () => {
    const run = await mkdtemp(join(tmpdir(), 'orca-ha-fence-'))
    dirs.push(run)
    const { child, exited } = await startReplica(run, Date.now() + 600_000)
    children.push(child)
    await until(() => exists(join(run, 'started')))

    await writeFile(
      join(run, 'lease.json'),
      JSON.stringify({ epoch: EPOCH, renewDeadlineUnixMs: 1 })
    )

    expect(await exited).toBe(86)
    expect(JSON.parse(await readFile(join(run, `exited-${EPOCH}.json`), 'utf8'))).toEqual({
      epoch: EPOCH,
      code: 86
    })
  })

  it('refuses to start orca on an expired lease', { timeout: 20_000 }, async () => {
    const run = await mkdtemp(join(tmpdir(), 'orca-ha-fence-'))
    dirs.push(run)
    const { child, exited } = await startReplica(run, 1)
    children.push(child)

    expect(await exited).toBe(86)
    expect(await exists(join(run, 'started'))).toBe(false)
  })
})
