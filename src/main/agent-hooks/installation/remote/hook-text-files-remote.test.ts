import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeTextFileRemoteAtomic } from './hook-text-files-remote'
import { localDiskSftp } from './local-disk-sftp.test-fixture'

describe.skipIf(process.platform === 'win32')('writing a linked remote config', () => {
  let root: string
  let link: string
  let target: string

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-linked-remote-config-')))
    link = join(root, 'claude', 'settings.json')
    target = join(root, 'dotfiles', 'settings.json')
    mkdirSync(join(root, 'claude'))
    mkdirSync(join(root, 'dotfiles'))
    symlinkSync('../dotfiles/settings.json', link)
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('updates the target and keeps the link', async () => {
    writeFileSync(target, 'old')
    chmodSync(target, 0o640)

    expect(
      await writeTextFileRemoteAtomic(localDiskSftp({ home: root }), link, 'new', {
        computedFrom: 'old'
      })
    ).toBe(true)

    expect(lstatSync(link).isSymbolicLink()).toBe(true)
    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(statSync(target).mode & 0o777).toBe(0o640)
    expect(readdirSync(join(root, 'claude'))).toEqual(['settings.json'])
    expect(readdirSync(join(root, 'dotfiles'))).toEqual(['settings.json'])
  })

  it('refuses a dangling link instead of replacing it', async () => {
    await expect(
      writeTextFileRemoteAtomic(localDiskSftp({ home: root }), link, 'new')
    ).rejects.toThrow('is a link that does not lead to a file')
    expect(lstatSync(link).isSymbolicLink()).toBe(true)
  })

  it("never takes over another user's linked file", async () => {
    writeFileSync(target, 'old')
    const sftp = localDiskSftp({
      home: root,
      uidForPath: (path) => (path.endsWith('.tmp') ? 0 : 1001)
    })

    await writeTextFileRemoteAtomic(sftp, link, 'new')

    expect(readFileSync(link, 'utf8')).toBe('new')
    expect(readFileSync(target, 'utf8')).toBe('old')
    expect(readdirSync(join(root, 'dotfiles'))).toEqual(['settings.json'])
  })

  it('refuses to publish when the link is retargeted to identical bytes during staging', async () => {
    const otherTarget = join(root, 'dotfiles', 'other.json')
    writeFileSync(target, 'old')
    writeFileSync(otherTarget, 'old')
    const sftp = localDiskSftp({ home: root })
    const origChmod = sftp.chmod
    let retargeted = false
    sftp.chmod = (path, mode, callback) => {
      if (!retargeted && path.endsWith('.tmp')) {
        retargeted = true
        unlinkSync(link)
        symlinkSync('../dotfiles/other.json', link)
      }
      origChmod(path, mode, callback)
    }

    expect(await writeTextFileRemoteAtomic(sftp, link, 'new', { computedFrom: 'old' })).toBe(false)
    expect(readFileSync(target, 'utf8')).toBe('old')
    expect(readFileSync(otherTarget, 'utf8')).toBe('old')
  })
})
