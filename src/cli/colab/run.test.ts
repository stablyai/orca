import { randomUUID } from 'node:crypto'
import { parseUsage } from '../../shared/colab/accounts'
import { listRuns, readResult, saveRun } from '../../shared/colab/history'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { inputFile, workspacePath } from '../../shared/colab/workspace-files'

it('keeps workspace files inside the selected root across platforms and directory links', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-files-')))
  try {
    const workspace = path.join(root, 'project')
    await mkdir(workspace)
    await writeFile(path.join(root, 'private.txt'), 'fixture')
    await symlink(root, path.join(workspace, 'linked'), 'junction')
    await expect(inputFile(workspace, 'linked/private.txt')).rejects.toThrow('inside the workspace')
    expect(() => workspacePath('outputs\\..\\private.txt')).toThrow()
    expect(() => workspacePath('C:\\private.txt')).toThrow()
    expect(workspacePath('data/test set.csv')).toBe('data/test set.csv')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('never redirects a literal POSIX backslash to a different file', async () => {
  if (process.platform === 'win32') {
    expect(workspacePath('nested\\train.py')).toBe('nested/train.py')
    return
  }
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-path-')))
  try {
    await mkdir(path.join(root, 'nested'))
    await writeFile(path.join(root, 'nested', 'train.py'), 'nested')
    await writeFile(path.join(root, 'nested\\train.py'), 'literal')
    await expect(inputFile(root, 'nested\\train.py')).rejects.toThrow('literal backslash')
    expect(await inputFile(root, 'nested/train.py')).toBe(
      await realpath(path.join(root, 'nested', 'train.py'))
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps finished metrics readable after the runtime is removed and scopes them to the workspace', async () => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-history-')))
  const id = randomUUID()
  try {
    const workspace = path.join(base, 'project')
    await mkdir(workspace)
    await writeFile(path.join(workspace, 'metrics.json'), '{"loss":0.25}')
    await saveRun(base, {
      id,
      workspace,
      email: 'test@example.org',
      hardware: 'T4',
      scripts: ['train.py'],
      outputs: ['metrics.json'],
      phase: 'completed',
      startedAt: '2026-12-08T09:00:00.000Z',
      updatedAt: '',
      artifacts: { 'metrics.json': 'metrics.json' }
    })
    expect((await listRuns(base, workspace)).map((r) => r.id)).toEqual([id])
    expect(await listRuns(base, base)).toEqual([])
    await expect(readResult(base, id, 'metrics.json', base)).rejects.toThrow('another workspace')
    await expect(readResult(base, id, 'other.json', workspace)).rejects.toThrow('declared JSON')
    expect(await readResult(base, id, 'metrics.json', workspace)).toEqual({
      file: 'metrics.json',
      source: 'workspace',
      value: { loss: 0.25 }
    })
    await writeFile(path.join(workspace, 'metrics.json'), '1'.repeat(65537))
    await expect(readResult(base, id, 'metrics.json', workspace)).rejects.toThrow('64 KiB')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

it('reads account-wide compute-unit reports and treats missing values as unavailable', () => {
  expect(
    parseUsage('Current balance: 298.53 compute units\nUsage rate: 0.07/hr\nActive assignments: 2')
  ).toMatchObject({
    balance: 298.53,
    unitsPerHour: 0.07,
    runtimes: 2
  })
  expect(
    parseUsage('Current balance: 0.00 compute units\nUsage rate: 0.00/hr\nActive assignments: 0')
  ).toMatchObject({
    balance: 0,
    unitsPerHour: 0,
    runtimes: 0
  })
  expect(() => parseUsage('Usage is unavailable')).toThrow('unrecognized usage report')
})
