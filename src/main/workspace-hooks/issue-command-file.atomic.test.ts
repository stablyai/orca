import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getIssueCommandFilePath, writeIssueCommand } from './issue-command-file'

const failure = vi.hoisted(() => ({ armWrite: false, armGitignoreWrite: false, repoRoot: '' }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const writeFile: typeof actual.writeFile = async (path, data, options) => {
    if (failure.armWrite && String(path).includes('.orca-save-')) {
      await actual.writeFile(path, 'half', options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    if (failure.armGitignoreWrite && dirname(String(path)) === failure.repoRoot) {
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
    failure.repoRoot = realpathSync.native(repoDir)
    writeFileSync(join(repoDir, '.gitignore'), '.orca\n', 'utf8')
    mkdirSync(join(repoDir, '.orca'))
  })

  afterEach(() => {
    failure.armWrite = false
    failure.armGitignoreWrite = false
    rmSync(repoDir, { recursive: true, force: true })
  })

  it('keeps the previous override and leaves no temp file when a write runs out of space', async () => {
    writeFileSync(commandPath(), 'echo old\n', 'utf8')

    failure.armWrite = true
    await expect(writeIssueCommand(repoDir, 'echo new')).rejects.toThrow('no space left on device')

    expect(readFileSync(commandPath(), 'utf8')).toBe('echo old\n')
    expect(readdirSync(join(repoDir, '.orca'))).toEqual(['issue-command'])
  })

  it('does not bring back a cleared review override when an earlier save is still waiting', async () => {
    await Promise.all([
      writeIssueCommand(repoDir, 'old', {}, 'review'),
      writeIssueCommand(repoDir, '', {}, 'review')
    ])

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
