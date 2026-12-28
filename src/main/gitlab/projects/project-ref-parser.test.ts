import { expect, it } from 'vitest'

import { encodedProject } from './project-path-encoding'
import { parseRemoteProjectRefCandidate, stripGitLabSubfolder } from './project-ref-parser'

it.each([
  ['ssh://git@gitlab.com/team/my%2Dapp.git', 'team%2Fmy-app'],
  ['https://gitlab.com/team%2Fsub/my%2Dapp.git', 'team%2Fsub%2Fmy-app'],
  ['https://gitlab.com/team%ZZ/my%2Dapp.git', 'team%25ZZ%2Fmy-app'],
  ['git@gitlab.com:team/my%2Dapp.git', 'team%2Fmy%252Dapp']
])('decodes only URL paths before REST encoding for %s', (remote, expected) => {
  const project = parseRemoteProjectRefCandidate(remote)
  expect(project && encodedProject(project.path)).toBe(expected)
})

it('treats a Windows drive-path remote as a local path, not an scp-like host', () => {
  expect(parseRemoteProjectRefCandidate('C:/Users/me/repos/team/app.git')).toBeNull()
  expect(parseRemoteProjectRefCandidate('gitlab.example:team/app.git')?.host).toBe('gitlab.example')
})

it('strips one complete subfolder prefix and leaves other paths unchanged', () => {
  const ref = (path: string) => ({ host: 'gitlab.example', path })
  expect(stripGitLabSubfolder(ref('gitlab/gitlab/team/app'), 'gitlab')).toEqual({
    host: 'gitlab.example',
    path: 'gitlab/team/app',
    subfolder: 'gitlab'
  })
  expect(stripGitLabSubfolder(ref('tools/gitlab/team/app'), 'tools/gitlab')).toEqual({
    host: 'gitlab.example',
    path: 'team/app',
    subfolder: 'tools/gitlab'
  })
  expect(stripGitLabSubfolder(ref('my-git/team/app'), 'my%2Dgit')).toEqual({
    host: 'gitlab.example',
    path: 'team/app',
    subfolder: 'my%2Dgit'
  })
  for (const path of ['gitlab', 'gitlab/', 'gitlabx/team/app', 'team/gitlab/app']) {
    expect(stripGitLabSubfolder(ref(path), 'gitlab')).toEqual(ref(path))
  }
})
