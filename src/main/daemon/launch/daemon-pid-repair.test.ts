import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { replaceDaemonPidFile } from './daemon-spawner'

it('only repairs the exact record observed before metadata collection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-repair-'))
  const path = join(dir, 'daemon.pid')
  const owner = { pid: 21, startedAtMs: 1, launchNonce: 'observed' }
  const replacement = '{"pid":21,"startedAtMs":1,"launchNonce":"replacement"}'
  try {
    await writeFile(path, replacement)
    expect(replaceDaemonPidFile(path, owner, null)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(replacement)
    expect(replaceDaemonPidFile(path, owner, '{"pid":19}')).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(replacement)
    expect(replaceDaemonPidFile(path, owner, replacement)).toBe(true)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(owner)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
