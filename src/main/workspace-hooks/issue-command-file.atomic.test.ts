import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getIssueCommandFilePath,
  writeIssueCommand,
  writeIssueCommandUnlessWslStopped
} from './issue-command-file'

const failure = vi.hoisted(() => ({ armWrite: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const writeFile: typeof actual.writeFile = async (path, data, options) => {
    if (failure.armWrite && typeof path === 'string' && path.includes('.orca-save-')) {
      await actual.writeFile(path, 'half', options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    return actual.writeFile(path, data, options)
  }
  return { ...actual, writeFile }
})

describe('issue-command atomic write', () => {
  let repoDir: string
  const commandPath = (): string => getIssueCommandFilePath(repoDir)

  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), 'orca-issue-cmd-atomic-'))
    writeFileSync(join(repoDir, '.gitignore'), '.orca\n', 'utf8')
    mkdirSync(join(repoDir, '.orca'))
  })

  afterEach(() => {
    failure.armWrite = false
    rmSync(repoDir, { recursive: true, force: true })
  })

  it('keeps non-UTF-8 ignore patterns intact when appending the local command rule', async () => {
    const gitignore = join(repoDir, '.gitignore')
    writeFileSync(gitignore, Buffer.from('café.log', 'latin1'))

    await writeIssueCommand(repoDir, 'echo example')

    const actual = readFileSync(gitignore)
    const expected = Buffer.from('café.log\n.orca\n', 'latin1')
    expect(actual).toHaveLength(expected.length)
    expect(actual.equals(expected)).toBe(true)
  })

  it('keeps the previous override and leaves no temp file when a write runs out of space', async () => {
    writeFileSync(commandPath(), 'echo old\n', 'utf8')

    failure.armWrite = true
    await expect(writeIssueCommand(repoDir, 'echo new')).rejects.toThrow('no space left on device')

    expect(readFileSync(commandPath(), 'utf8')).toBe('echo old\n')
    expect(readdirSync(join(repoDir, '.orca'))).toEqual(['issue-command'])
  })

  // Lost data: the save would land after the clear and bring the removed command back.
  it('keeps a clear made while an earlier save is still running', async () => {
    const save = writeIssueCommandUnlessWslStopped(repoDir, 'echo typed', {})
    await writeIssueCommandUnlessWslStopped(repoDir, '', {})
    await save

    expect(readdirSync(join(repoDir, '.orca'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32')(
    'writes through dotfiles symlinks instead of replacing them',
    async () => {
      const linked = join(repoDir, 'dotfiles-issue-command')
      writeFileSync(linked, 'echo old\n', 'utf8')
      symlinkSync(linked, commandPath())
      const linkedGitignore = join(repoDir, 'dotfiles-gitignore')
      writeFileSync(linkedGitignore, 'node_modules\n', 'utf8')
      const gitignorePath = join(repoDir, '.gitignore')
      rmSync(gitignorePath)
      symlinkSync(linkedGitignore, gitignorePath)

      await writeIssueCommand(repoDir, 'echo linked')

      expect(lstatSync(commandPath()).isSymbolicLink()).toBe(true)
      expect(readFileSync(linked, 'utf8')).toBe('echo linked\n')
      expect(lstatSync(gitignorePath).isSymbolicLink()).toBe(true)
      expect(readFileSync(linkedGitignore, 'utf8')).toBe('node_modules\n.orca\n')
    }
  )
})
