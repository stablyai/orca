import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration
} from '../../../../shared/git/status/git-path-decoration'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { getStatus } from './status-read'

const GIT_IDENTITY = ['-c', 'user.name=Orca Test', '-c', 'user.email=orca@example.test']

describe('getStatus ignoreCase for Explorer and tab badges', () => {
  it('reports ignoreCase from core.ignorecase so mismatched-case disk paths match Git badges only when enabled', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-status-ignore-case-'))
    const git = (...args: string[]) => gitExecFileAsync(args, { cwd: root })
    try {
      await git('init', '--quiet')
      await git('config', 'core.ignorecase', 'true')
      mkdirSync(join(root, 'src', 'Components'), { recursive: true })
      writeFileSync(join(root, 'src', 'Components', 'Button.tsx'), 'export const Button = 1\n')
      await git('add', '.')
      await git(...GIT_IDENTITY, 'commit', '-qm', 'Button')

      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
        cwd: root,
        input: 'export const Card = 1\n',
        encoding: 'utf8'
      })
      await git(
        'update-index',
        '--add',
        '--cacheinfo',
        `100644,${blob.trim()},src/components/Card.tsx`
      )
      await git(...GIT_IDENTITY, 'commit', '-qm', 'Card')
      await git('checkout', '-q', '--', '.')

      // Git's spelling, so a case-sensitive disk edits the tracked file too.
      writeFileSync(
        join(root, 'src', 'components', 'Card.tsx'),
        'export const Card = 1\n// changed\n'
      )

      const status = await getStatus(root, { includeLineStats: false })
      expect(status.ignoreCase).toBe(true)
      expect(status.entries.some((entry) => entry.path === 'src/components/Card.tsx')).toBe(true)

      const fileMap = buildStatusMap(status.entries, status.ignoreCase === true)
      const folderMap = buildFolderStatusMap(status.entries, status.ignoreCase === true)
      expect(getPathDecoration(fileMap, 'src/Components/Card.tsx')).toBe('modified')
      expect(getPathDecoration(folderMap, 'src/Components')).toBe('modified')
      expect(getPathDecoration(fileMap, 'src/Components/Button.tsx')).toBeNull()

      // The includeIgnored branch skips untracked-directory expansion and still populates ignoreCase.
      const statusWithIgnored = await getStatus(root, {
        includeIgnored: true,
        includeLineStats: false
      })
      expect(statusWithIgnored.ignoreCase).toBe(true)

      await git('config', 'core.ignorecase', 'false')
      const caseSensitiveStatus = await getStatus(root, { includeLineStats: false })
      expect(caseSensitiveStatus.ignoreCase).toBeUndefined()
      const exactFileMap = buildStatusMap(status.entries, caseSensitiveStatus.ignoreCase === true)
      const exactFolderMap = buildFolderStatusMap(
        status.entries,
        caseSensitiveStatus.ignoreCase === true
      )
      expect(getPathDecoration(exactFileMap, 'src/Components/Card.tsx')).toBeNull()
      expect(getPathDecoration(exactFolderMap, 'src/Components')).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
