import { ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import type * as BundledRipgrepSpawn from '../../../ripgrep/bundled-ripgrep-spawn'
import { listMarkdownDocuments } from './markdown-documents'

vi.mock('../../../ripgrep/bundled-ripgrep-spawn', async (importOriginal) => {
  const actual = await importOriginal<typeof BundledRipgrepSpawn>()
  return { ...actual, spawnBundledRipgrep: vi.fn(actual.spawnBundledRipgrep) }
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
})
