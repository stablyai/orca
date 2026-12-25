import { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import type * as BundledRipgrepSpawn from '../../../ripgrep/bundled-ripgrep-spawn'
import { listMarkdownDocuments } from './markdown-documents'

vi.mock('../../../ripgrep/bundled-ripgrep-spawn', async (importOriginal) => {
  const actual = await importOriginal<typeof BundledRipgrepSpawn>()
  return { spawnBundledRipgrep: vi.fn(actual.spawnBundledRipgrep) }
})

class FailedRipgrep extends ChildProcess {
  override stdout = new PassThrough()
  override stderr = new PassThrough()
}

/** rg that wrote nothing to stdout and exited 2 with this stderr. */
function ripgrepExitingWith(stderr: string): FailedRipgrep {
  const child = new FailedRipgrep()
  child.stdout.end()
  child.stderr.end(stderr)
  void Promise.all([
    new Promise((resolve) => child.stdout.once('end', resolve)),
    new Promise((resolve) => child.stderr.once('end', resolve))
  ]).then(() => child.emit('close', 2, null))
  child.stdout.resume()
  return child
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-markdown-listing-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  vi.mocked(spawnBundledRipgrep).mockClear()
  vi.unstubAllEnvs()
})

describe('listMarkdownDocuments', () => {
  it('lists nothing for a root deleted before rg could start', async () => {
    rmSync(root, { recursive: true })

    await expect(listMarkdownDocuments(root)).resolves.toEqual([])
    expect(spawnBundledRipgrep).toHaveBeenCalledOnce()
  })

  it('lists nothing for a root deleted before rg read its cwd', async () => {
    vi.mocked(spawnBundledRipgrep).mockImplementationOnce(() => {
      rmSync(root, { recursive: true })
      return ripgrepExitingWith(
        'rg: failed to get current working directory: No such file or directory (os error 2)'
      )
    })

    await expect(listMarkdownDocuments(root)).resolves.toEqual([])
  })

  it('still reports a listing failure for a root that exists', async () => {
    vi.mocked(spawnBundledRipgrep).mockImplementationOnce(() =>
      ripgrepExitingWith('rg: docs: Permission denied (os error 13)')
    )

    await expect(listMarkdownDocuments(root)).rejects.toThrow(
      'Markdown document listing failed (2): rg: docs: Permission denied (os error 13)'
    )
  })

  it.runIf(process.platform === 'darwin')(
    'follows a retargeted Library exclusion across listings through a workspace alias',
    async () => {
      vi.stubEnv('HOME', root)
      const workspace = join(root, 'workspace')
      const alias = join(root, 'alias')
      const library = join(root, 'Library')
      for (const folder of ['first', 'second']) {
        mkdirSync(join(workspace, folder), { recursive: true })
        writeFileSync(join(workspace, folder, 'note.md'), '')
      }
      symlinkSync(workspace, alias)
      symlinkSync(join(workspace, 'first'), library)
      const list = async () => (await listMarkdownDocuments(alias)).map((doc) => doc.relativePath)
      await expect(list()).resolves.toEqual(['second/note.md'])
      unlinkSync(library)
      symlinkSync(join(workspace, 'second'), library)
      await expect(list()).resolves.toEqual(['first/note.md'])
    }
  )

  it.runIf(process.platform === 'darwin')(
    'skips the home Library only when the workspace contains it',
    async () => {
      const home = join(root, 'me[1]')
      vi.stubEnv('HOME', home)
      for (const folder of ['Library/Caches', 'project/Library']) {
        mkdirSync(join(home, folder), { recursive: true })
        writeFileSync(join(home, folder, 'note.md'), '')
      }
      const list = async (workspace: string): Promise<string[]> =>
        (await listMarkdownDocuments(workspace)).map((document) => document.relativePath)

      await expect(list(root)).resolves.toEqual(['me[1]/project/Library/note.md'])
      await expect(list(home)).resolves.toEqual(['project/Library/note.md'])
      await expect(list(join(home, 'Library'))).resolves.toEqual(['Caches/note.md'])
    }
  )
})
