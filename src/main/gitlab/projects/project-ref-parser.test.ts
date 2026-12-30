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
  for (const path of ['https://github.com', 'https%3A%2F%2Fgithub.com', 'ssh+git://github.com']) {
    const url = `https://proxy.example/${path}/org/repo.git`
    expect(parseGitLabProjectRefCandidate(url), path).toBeNull()
    // Review lookup skips a foreign push URL by its host, so the proxy must still parse here.
    expect(parseRemoteProjectRefCandidate(url)?.host, path).toBe('proxy.example')
  }
  expect(
    parseGitLabProjectRefCandidate(
      'ssh+git://proxy.example/ssh+git://internal.example/org/repo.git'
    )
  ).toBeNull()
  for (const [url, path] of [
    ['https://gitlab.example/gitlab/team/repo.git', 'gitlab/team/repo'],
    ['https://gitlab.example/mirrors/github.com/org/repo.git', 'mirrors/github.com/org/repo'],
    ['git@gitlab.example:github.com/team/repo.git', 'github.com/team/repo'],
    ['ssh+git://git@gitlab.example:2222/team/repo.git', 'team/repo'],
    ['git@[gitlab.example:2222]:team/repo.git', 'team/repo'],
    ['[git@gitlab.example:2222]:team/repo.git', 'team/repo']
  ]) {
    expect(parseGitLabProjectRefCandidate(url)).toEqual({ host: 'gitlab.example', path })
  }
  expect(parseGitLabProjectRefCandidate('git@[altssh.gitlab.com:443]:team/repo.git')).toEqual({
    host: 'gitlab.com',
    path: 'team/repo'
  })
  expect(parseGitLabProjectRefCandidate('git@[2001:db8::1]:team/repo.git')).toEqual({
    host: '[2001:db8::1]',
    path: 'team/repo'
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
