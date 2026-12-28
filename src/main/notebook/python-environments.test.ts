import { join, resolve } from 'node:path'
import * as processHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { venvInterpreterSegments } from '#shared/editor/notebooks/notebook-venv-location'
import { describePython, findWorkspaceInterpreters } from './python-environments'

const windows = process.platform === 'win32'

it.each([
  ['cp1252', String.raw`C:\Users\José\My Project\.venv\Scripts\python.exe`],
  ['gbk', String.raw`C:\Users\张三\工作 目录\python.exe`]
])('preserves the interpreter path with %s stdout', async (encoding, executable) => {
  const { runProcess } = processHost
  const probe = vi.spyOn(processHost, 'runProcess').mockImplementationOnce((spec) =>
    runProcess({
      ...spec,
      args: ['-c', `import sys; sys.executable = sys.argv[1]\n${spec.args?.[1]}`, executable],
      env: { ...process.env, PYTHONIOENCODING: encoding }
    })
  )
  try {
    const environment = await describePython(windows ? 'python' : 'python3')
    expect(environment).toMatchObject({ path: executable, version: expect.stringMatching(/^3\./) })
  } finally {
    probe.mockRestore()
  }
})

it('stays inside the workspace root by whole segments, not by a ".." name prefix', () => {
  const parent = resolve('/orca-notebook-fixture')
  const root = join(parent, 'demo')
  const rootPython = join(root, '.venv', ...venvInterpreterSegments(windows))
  const parentPython = join(parent, '.venv', ...venvInterpreterSegments(windows))
  const exists = (path: string): boolean => path === rootPython || path === parentPython
  const find = (notebook: string): string[] =>
    findWorkspaceInterpreters(notebook, root, process.platform, exists)

  expect(find(join(root, '..notes', 'book.ipynb'))).toEqual([rootPython])
  expect(find(`${root}/../other/book.ipynb`)).toEqual([])
  expect(
    findWorkspaceInterpreters(
      join(root, 'notes', 'book.ipynb'),
      `${parent}/x/../demo`,
      process.platform,
      exists
    )
  ).toEqual([rootPython])
})
