import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  parseWslFoldersPresent,
  readWslFoldersPresent,
  WSL_FOLDERS_PRESENT_SCRIPT
} from './wsl-move-new-host-folders'

const transports = vi.hoisted((): { options: unknown[] } => ({ options: [] }))
vi.mock('../../wsl/orcad/wsl-orcad-host-transport', () => ({
  createWslOrcadHostTransport: (options: unknown) => {
    transports.options.push(options)
    return { dispose: () => {} }
  }
}))
vi.mock('../../ssh/remote-exec/remote-exec-command', () => ({
  execCommand: async () => '1\n'
}))

describe('the replaced distro’s folder check account', () => {
  it('runs as the host’s pinned account (or the default user), never as root', async () => {
    await readWslFoldersPresent('wsl:ubuntu', 'Ubuntu', ['/home/dev/a', 'bad\npath'])
    expect(transports.options).toHaveLength(1)
    expect(transports.options[0]).not.toHaveProperty('user')
  })
})

describe.skipIf(process.platform === 'win32')('the replaced distro’s folder check', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('answers each path in order, a name with spaces or quotes included', () => {
    const root = mkdtempSync(join(tmpdir(), 'wsl-folders-'))
    dirs.push(root)
    const there = join(root, `it's here $HOME`)
    mkdirSync(there)
    const paths = [join(root, 'gone'), there, join(root, 'also gone')]
    const output = execFileSync('sh', ['-c', WSL_FOLDERS_PRESENT_SCRIPT], {
      input: `${paths.join('\n')}\n`,
      encoding: 'utf8'
    })
    expect([...parseWslFoldersPresent(paths, output)]).toEqual([there])
  })

  it('counts a short answer as not there', () => {
    expect([...parseWslFoldersPresent(['/a', '/b'], '1\n')]).toEqual(['/a'])
  })
})
