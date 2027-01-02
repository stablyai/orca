import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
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
    settings: { workspaceDir, nestWorkspaces: false, branchPrefix: 'none' },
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

  it('nests under the project basename when nestWorkspaces is enabled', async () => {
    const workspaceDir = await createWorkspaceDir()
    const repo: Repo = {
      id: 'repo-nested',
      path: path.join(workspaceDir, 'projects', 'multi-repo'),
      displayName: 'multi-repo',
      badgeColor: '#000000',
      addedAt: 0
    }
    const { taskRootPath } = await resolvePlainFolderTaskRootPath({
      repo,
      settings: { workspaceDir, nestWorkspaces: true, branchPrefix: 'none' },
      requestedName: 'feature-a',
      fallbackId: 'abc123'
    })
    expect(taskRootPath).toBe(path.join(workspaceDir, 'multi-repo', 'feature-a'))
  })

  it('refuses to nest inside an existing task root or Git checkout occupying the parent path', async () => {
    const workspaceDir = await createWorkspaceDir()
    const repo: Repo = {
      id: 'repo-conflict',
      path: path.join(workspaceDir, 'projects', 'multi-repo'),
      displayName: 'multi-repo',
      badgeColor: '#000000',
      addedAt: 0
    }
    const occupiedParent = path.join(workspaceDir, 'multi-repo')
    await fs.mkdir(occupiedParent, { recursive: true })
    await fs.writeFile(path.join(occupiedParent, '.orca-task-folder.json'), '{}\n', 'utf8')

    await expect(
      resolvePlainFolderTaskRootPath({
        repo,
        settings: { workspaceDir, nestWorkspaces: true, branchPrefix: 'none' },
        requestedName: 'new-task',
        fallbackId: 'abc123'
      })
    ).rejects.toThrow(/already an existing workspace or Git checkout/)
    await expect(fs.access(path.join(occupiedParent, 'new-task'))).rejects.toThrow()

    await fs.rm(path.join(occupiedParent, '.orca-task-folder.json'))
    await expect(
      resolvePlainFolderTaskRootPath({
        repo,
        settings: { workspaceDir, nestWorkspaces: true, branchPrefix: 'none' },
        requestedName: 'new-task',
        fallbackId: 'abc123',
        existingTaskRoots: [occupiedParent]
      })
    ).rejects.toThrow(/already an existing workspace/)
    await expect(fs.access(path.join(occupiedParent, 'new-task'))).rejects.toThrow()
  })
})
