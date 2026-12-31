import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readSupervisedOrcadBase } from './serve-orcad-supervised-base'

let parent: string
beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), 'orca-server-base-'))
})
afterEach(() => rm(parent, { recursive: true, force: true }))

it('finds a server unpacked into a folder that is itself named orcad', async () => {
  const root = join(parent, 'orcad')
  await mkdir(join(root, 'bin'), { recursive: true })
  await writeFile(join(root, 'bin', 'orca-ide'), '')
  await writeFile(
    join(root, 'VERSION'),
    'orca 1.4.290\norcad 0.1.0+111111111111\ntarget linux-x64-glibc\nnode 24.1.0\n'
  )

  const base = await readSupervisedOrcadBase(root, join(parent, 'profile'))

  expect(base).toMatchObject({ kind: 'tarball', appVersion: '1.4.290', runtime: 'node' })
  expect(await base?.build()).toEqual({
    orcadVersion: '0.1.0+111111111111',
    dir: join(root, 'orcad')
  })
})
