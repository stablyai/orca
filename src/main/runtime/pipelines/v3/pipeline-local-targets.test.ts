import { runProcess } from '@orca/process-host'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { targetSlotKey } from '../../../../shared/pipelines/v3/pipeline-v3-target'
import {
  observeLocalPipelineTarget,
  type PipelineResourceWorkspace
} from './pipeline-local-targets'

it('observes the actual per-worktree Git index and a replaced folder incarnation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-resource-targets-'))
  const primary = join(root, 'repo with spaces')
  const linked = join(root, 'linked checkout')
  const folder = join(root, 'folder')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))
  )
  const config = join(root, 'git-config')
  const git = async (...args: string[]) => {
    const result = await runProcess({
      program: 'git',
      cwd: primary,
      args,
      env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config },
      timeoutMs: 10000,
      maxOutputBytes: 16384
    })
    if (result.code !== 0) {
      throw new Error(result.stderr)
    }
  }
  const workspace: PipelineResourceWorkspace = {
    id: 'first-workspace',
    instanceId: 'instance-a',
    path: primary,
    projectId: 'project',
    hostId: 'local',
    kind: 'git'
  }
  try {
    await Promise.all([mkdir(primary), mkdir(folder), writeFile(config, '')])
    await git('init')
    await writeFile(join(primary, 'file.txt'), 'one')
    await git('add', 'file.txt')
    await git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-m',
      'initial'
    )
    await git('worktree', 'add', '-b', 'linked-fixture', linked)

    const original = await observeLocalPipelineTarget(workspace, 'git.index')
    const sibling = await observeLocalPipelineTarget(
      { ...workspace, id: 'sibling', instanceId: 'instance-b', path: linked },
      'git.index'
    )
    expect(original?.expected.kind).toBe('existing')
    expect(sibling?.expected.kind).toBe('existing')
    expect(targetSlotKey(original!)).not.toBe(targetSlotKey(sibling!))
    await writeFile(join(primary, 'file.txt'), 'two')
    await git('add', 'file.txt')
    const updated = await observeLocalPipelineTarget(workspace, 'git.index')
    expect(targetSlotKey(updated!)).toBe(targetSlotKey(original!))
    expect(updated?.expected).not.toEqual(original?.expected)

    const folderWorkspace = { ...workspace, path: folder, kind: 'folder' as const }
    const before = await observeLocalPipelineTarget(folderWorkspace, 'workspace')
    await rename(folder, join(root, 'removed-slot'))
    await mkdir(folder)
    const after = await observeLocalPipelineTarget(folderWorkspace, 'workspace')
    expect(targetSlotKey(before!)).toBe(targetSlotKey(after!))
    expect(before?.expected).not.toEqual(after?.expected)
    expect(await observeLocalPipelineTarget(folderWorkspace, 'git.index')).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
