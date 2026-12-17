import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeAutomationStartDir } from '../../shared/automations/launch/automation-start-directory'
import {
  isWithinAutomationWorkspace,
  resolveAutomationStartDirectory
} from './automation-start-directory'

it('uses case-sensitive guest paths within the same WSL distro', async () => {
  const root = '//wsl.localhost/Ubuntu/home/user/Workspace'
  await expect(
    isWithinAutomationWorkspace('//wsl$/ubuntu/home/user/Workspace/app', root)
  ).resolves.toBe(true)
  await expect(
    isWithinAutomationWorkspace('//wsl$/Ubuntu/home/user/workspace/app', root)
  ).resolves.toBe(false)
  await expect(
    isWithinAutomationWorkspace('//wsl$/Debian/home/user/Workspace/app', root)
  ).resolves.toBe(false)
})

it('keeps a folder component intact when the CLI and runtime both normalize it', () => {
  const normalized = normalizeAutomationStartDir('app /')

  expect(normalized).toBe('app ')
  expect(normalizeAutomationStartDir(normalized)).toBe('app ')
})

describe('resolveAutomationStartDirectory', () => {
  let fixture: string
  let workspace: string

  beforeEach(async () => {
    fixture = await mkdtemp(join(await realpath(tmpdir()), 'orca-automation-start-dir-'))
    workspace = join(fixture, 'workspace')
    await mkdir(join(workspace, 'packages', 'app'), { recursive: true })
  })

  afterEach(async () => {
    await rm(fixture, { recursive: true, force: true })
  })

  it('accepts either separator and resolves against the selected workspace', async () => {
    await expect(resolveAutomationStartDirectory(workspace, 'packages\\app')).resolves.toBe(
      join(workspace, 'packages', 'app')
    )
  })

  it('rejects a symlink or junction that points outside the workspace', async () => {
    await symlink(
      fixture,
      join(workspace, 'outside'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await expect(resolveAutomationStartDirectory(workspace, 'outside')).rejects.toThrow(
      'outside the workspace'
    )
  })

  it('rejects missing paths and files without falling back to the root', async () => {
    await writeFile(join(workspace, 'file.txt'), 'text')

    await expect(resolveAutomationStartDirectory(workspace, 'missing')).rejects.toThrow(
      'Could not open'
    )
    await expect(resolveAutomationStartDirectory(workspace, 'file.txt')).rejects.toThrow(
      'not a directory'
    )
  })
})
