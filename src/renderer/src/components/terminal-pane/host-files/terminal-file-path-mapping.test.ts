import { expect, it } from 'vitest'
import { matchPanePathForm } from './terminal-file-path-mapping'

it.each([
  ['\\\\wsl.localhost\\Ubuntu\\home\\u\\repo\\a.md', '/home/u/a.md', '/home/u/repo/a.md'],
  ['//wsl$/Ubuntu/home/u/repo/a.md', '/home/u/a.md', '/home/u/repo/a.md'],
  ['C:\\repo\\pkg\\a.md', '/mnt/c/repo/a.md', '/mnt/c/repo/pkg/a.md'],
  ['C:\\repo\\pkg\\a.md', 'C:/repo/a.md', 'C:\\repo\\pkg\\a.md'],
  [
    '\\\\wsl.localhost\\Ubuntu\\x\\a.md',
    '//wsl.localhost/Ubuntu/a.md',
    '\\\\wsl.localhost\\Ubuntu\\x\\a.md'
  ],
  ['/srv/repo/pkg/a.md', '/srv/repo/a.md', '/srv/repo/pkg/a.md']
])('names host path %s as a pane at %s does', (hostPath, panePath, expected) => {
  expect(matchPanePathForm(hostPath, panePath)).toBe(expected)
})
