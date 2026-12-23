import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { sanitizeWorktreeBranchName } from '../../../ipc/worktrees/paths/worktree-name-sanitization'
import { resolvePlainFolderTaskRootPath } from './plain-folder-task-folder-plan'

const originalPlatform = process.platform
const tempDirs: string[] = []

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

async function createWorkspaceDir(): Promise<string> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-plain-plan-'))
  tempDirs.push(workspaceDir)
  return workspaceDir
}

async function resolveTaskNames(
  requestedName: string,
  workspaceDir?: string
): Promise<{ folder: string; branchName: string }> {
  workspaceDir ??= await createWorkspaceDir()
  const repo: Repo = {
    id: 'repo-1',
    path: path.join(workspaceDir, 'anchor'),
    displayName: 'anchor',
    badgeColor: '#000000',
    addedAt: 0
  }
  const { taskRootPath, branchName } = await resolvePlainFolderTaskRootPath({
    repo,
    settings: { workspaceDir, nestWorkspaces: false },
    requestedName,
    fallbackId: 'abc123'
  })
  return { folder: path.basename(taskRootPath), branchName }
}

afterEach(async () => {
  setPlatform(originalPlatform)
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

describe('resolvePlainFolderTaskRootPath', () => {
  it('escapes Windows device names and drops the trailing dots Git and Windows reject', async () => {
    setPlatform('win32')
    await expect(resolveTaskNames('CON')).resolves.toEqual({ folder: '_con', branchName: '_CON' })
    await expect(resolveTaskNames('feature/aux')).resolves.toEqual({
      folder: 'feature-_aux',
      branchName: 'feature/_aux'
    })
    await expect(resolveTaskNames('v1.')).resolves.toEqual({ folder: 'v1', branchName: 'v1' })
  })

  it('folds accented letters but keeps a fullwidth slash from nesting the branch', async () => {
    await expect(resolveTaskNames('Café Straße/Łódź')).resolves.toEqual({
      folder: 'cafe-strasse-lodz',
      branchName: 'Cafe-Strasse/Lodz'
    })
    await expect(resolveTaskNames('UI／UX fix')).resolves.toEqual({
      folder: 'ui-ux-fix',
      branchName: 'UI-UX-fix'
    })
  })

  it('derives the workspace folder from the branch after reserved .lock components are rewritten', async () => {
    await expect(resolveTaskNames('release.lock/handoff.lock')).resolves.toEqual({
      folder: 'release-lock-handoff-lock',
      branchName: 'release-lock/handoff-lock'
    })
  })

  it('gives a repeated name the same -N suffix on its folder and its branch', async () => {
    const workspaceDir = await createWorkspaceDir()
    await expect(resolveTaskNames('搜索', workspaceDir)).resolves.toEqual({
      folder: '搜索',
      branchName: '搜索'
    })
    await expect(resolveTaskNames('搜索', workspaceDir)).resolves.toEqual({
      folder: '搜索-2',
      branchName: '搜索-2'
    })
  })

  it('keeps non-Latin letters in a Git-valid branch and folder, like a single-repo branch', async () => {
    await expect(resolveTaskNames('feature/123_搜索优化')).resolves.toEqual({
      folder: 'feature-123_搜索优化',
      branchName: 'feature/123_搜索优化'
    })
    for (const name of ['feature/124_새 기능', 'fix/日本語のテスト', 'Задача/и\u0306']) {
      const { folder, branchName } = await resolveTaskNames(name)
      expect(branchName).toBe(sanitizeWorktreeBranchName(name))
      expect(folder).toBe(branchName.replaceAll('/', '-').toLowerCase())
      expect(() =>
        execFileSync('git', ['check-ref-format', '--branch', branchName], { stdio: 'ignore' })
      ).not.toThrow()
    }
    await expect(resolveTaskNames('!!! / ???')).resolves.toEqual({
      folder: 'workspace-abc123',
      branchName: 'workspace-abc123'
    })
  })

  it('keeps long CJK folder and branch names within the 255-byte file name limit', async () => {
    for (const name of ['搜'.repeat(100), `${'搜'.repeat(60)}/${'索'.repeat(59)}`]) {
      const { folder, branchName } = await resolveTaskNames(name)
      expect(Buffer.byteLength(folder)).toBeLessThanOrEqual(240)
      for (const segment of branchName.split('/')) {
        expect(Buffer.byteLength(segment)).toBeLessThanOrEqual(240)
      }
      expect(folder.startsWith('搜')).toBe(true)
      expect(() =>
        execFileSync('git', ['check-ref-format', '--branch', branchName], { stdio: 'ignore' })
      ).not.toThrow()
    }
    await expect(resolveTaskNames(`${'a'.repeat(235)}.lock-tail`)).resolves.toEqual({
      folder: `${'a'.repeat(235)}-lock`,
      branchName: `${'a'.repeat(235)}-lock`
    })
  })
})
