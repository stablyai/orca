import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseWslFoldersPresent, WSL_FOLDERS_PRESENT_SCRIPT } from './wsl-move-new-host-folders'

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
