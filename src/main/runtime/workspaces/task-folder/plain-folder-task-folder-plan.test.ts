import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolvePlainFolderTaskRootPath } from './plain-folder-task-folder-plan'

const originalPlatform = process.platform
const tempDirs: string[] = []

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

async function resolveTaskNames(
  requestedName: string
): Promise<{ folder: string; branchName: string }> {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-plain-plan-'))
  tempDirs.push(workspaceDir)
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
      folder: 'feature-aux',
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

  it('keeps CJK in branch names while folders stay ASCII-folded', async () => {
    await expect(resolveTaskNames('feature/123_搜索优化')).resolves.toEqual({
      folder: 'feature-123_',
      branchName: 'feature/123_搜索优化'
    })
    await expect(resolveTaskNames('feature/124_新增导出功能')).resolves.toEqual({
      folder: 'feature-124_',
      branchName: 'feature/124_新增导出功能'
    })
  })
})
