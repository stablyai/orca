import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareCommandFile } from './workflow-command-preparation'
import { supportsWorkspaceCommandHost } from './workflow-command-process'
import type { CommandPreparationInput } from '../../../../shared/pipelines/v3/workflow-command-preparation'

it.skipIf(!supportsWorkspaceCommandHost())(
  'creates new scripts only in the exact workspace and rejects stale updates',
  async () => {
    const fixture = await mkdtemp(join(await realpath(tmpdir()), 'orca-command-preparation-'))
    const root = join(fixture, 'worktree')
    const outside = join(fixture, 'outside')
    const workspace = {
      id: 'workspace',
      instanceId: 'first',
      path: root,
      projectId: 'project',
      hostId: 'local',
      kind: 'git' as const
    }
    let reads = 0
    let changeAfterLookup = Infinity
    function prepare(action: CommandPreparationInput['action']) {
      reads = 0
      return prepareCommandFile(
        {
          projectId: 'project',
          expectedRuntimeId: 'runtime',
          workspaceId: 'workspace',
          workspaceInstanceId: 'first',
          action
        },
        {
          assertScope() {},
          async lookupWorkspace() {
            return { ...workspace, instanceId: ++reads > changeAfterLookup ? 'second' : 'first' }
          },
          async chooseFile() {
            throw new Error('Write uses the confirmed path')
          }
        }
      )
    }
    const write = (path: string) => prepare({ kind: 'writeScript', path, text: 'abc' })

    try {
      await mkdir(root)
      await mkdir(outside)
      await symlink(outside, join(root, 'linked'))
      await writeFile(join(root, 'existing'), 'original bytes')
      for (const path of [
        '../outside/script',
        join(outside, 'script'),
        'linked/script',
        '.git/config'
      ]) {
        expect(await write(path)).toEqual({
          kind: 'failed',
          reason: 'pipeline_command_workspace_path'
        })
      }
      expect(await write('existing')).toEqual({
        kind: 'failed',
        reason: 'pipeline_command_script_exists'
      })
      expect(await readFile(join(root, 'existing'), 'utf8')).toBe('original bytes')
      await expect(lstat(join(outside, 'script'))).rejects.toMatchObject({ code: 'ENOENT' })
      changeAfterLookup = 1
      expect(await write('stale')).toEqual({
        kind: 'failed',
        reason: 'pipeline_workspace_instance_changed'
      })
      await expect(lstat(join(root, 'stale'))).rejects.toMatchObject({ code: 'ENOENT' })
      changeAfterLookup = Infinity
      expect(await write('new-script')).toEqual({
        kind: 'script',
        text: 'abc',
        pin: {
          path: 'new-script',
          sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
        }
      })
      expect(await readFile(join(root, 'new-script'), 'utf8')).toBe('abc')
      const update = {
        kind: 'updateScript',
        path: 'new-script',
        text: 'updated',
        sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
      } as const
      const competing = await Promise.all([
        prepare(update),
        prepare({ ...update, text: 'competing update' })
      ])
      const accepted = competing.filter((result) => result.kind === 'script')
      expect(accepted).toHaveLength(1)
      expect(competing).toContainEqual({
        kind: 'failed',
        reason: 'pipeline_command_script_changed'
      })
      expect(await readFile(join(root, 'new-script'), 'utf8')).toBe(accepted[0].text)
    } finally {
      await rm(fixture, { recursive: true, force: true })
    }
  }
)
