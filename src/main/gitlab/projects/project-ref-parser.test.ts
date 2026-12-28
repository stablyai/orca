import { expect, it } from 'vitest'

import {
  parseGitLabProjectRefCandidate,
  parseRemoteProjectRefCandidate,
  stripGitLabSubfolder
} from './project-ref-parser'

it('treats a Windows drive-path remote as a local path, not an scp-like host', () => {
  expect(parseRemoteProjectRefCandidate('C:/Users/me/repos/team/app.git')).toBeNull()
  expect(parseRemoteProjectRefCandidate('gitlab.example:team/app.git')?.host).toBe('gitlab.example')
})

it('rejects mirror-proxy paths instead of treating the proxy as GitLab', () => {
  for (const path of ['https://github.com', 'https%3A%2F%2Fgithub.com', 'github.com']) {
    expect(parseGitLabProjectRefCandidate(`https://proxy.example/${path}/org/repo.git`)).toBeNull()
  }
  expect(parseGitLabProjectRefCandidate('https://gitlab.example/gitlab/team/repo.git')).toEqual({
    host: 'gitlab.example',
    path: 'gitlab/team/repo'
  })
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
