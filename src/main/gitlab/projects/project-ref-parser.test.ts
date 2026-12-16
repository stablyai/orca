import { expect, it } from 'vitest'

import { parseRemoteProjectRefCandidate, stripGitLabSubfolder } from './project-ref-parser'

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
  for (const path of ['gitlab', 'gitlab/', 'gitlabx/team/app', 'team/gitlab/app']) {
    expect(stripGitLabSubfolder(ref(path), 'gitlab')).toEqual(ref(path))
  }
})
