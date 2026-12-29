import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { siteConfigMayRestrictHostKeys } from './ssh-g-config-resolution'

describe('siteConfigMayRestrictHostKeys', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('follows OpenSSH Include= and Include =/path directives when checking host-key policy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ssh-site-include-'))
    tempDirs.push(dir)

    const strictConf = join(dir, 'strict.conf')
    const emptyConf = join(dir, 'empty.conf')
    const eqMain = join(dir, 'main-eq.conf')
    const spacedEqMain = join(dir, 'main-spaced-eq.conf')
    const emptyMain = join(dir, 'main-empty.conf')

    await writeFile(strictConf, 'StrictHostKeyChecking yes\n')
    await writeFile(emptyConf, 'ServerAliveInterval 30\n')
    await writeFile(eqMain, `Include=${strictConf}\n`)
    await writeFile(spacedEqMain, `Include =${strictConf}\n`)
    await writeFile(emptyMain, `Include=${emptyConf}\n`)

    expect(await siteConfigMayRestrictHostKeys([eqMain])).toBe(true)
    expect(await siteConfigMayRestrictHostKeys([spacedEqMain])).toBe(true)
    expect(await siteConfigMayRestrictHostKeys([emptyMain])).toBe(false)
  })
})
