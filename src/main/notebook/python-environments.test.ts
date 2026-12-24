import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { venvInterpreterSegments } from '../../shared/editor/notebooks/notebook-venv-location'
import { findWorkspaceInterpreters } from './python-environments'

const windows = process.platform === 'win32'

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
