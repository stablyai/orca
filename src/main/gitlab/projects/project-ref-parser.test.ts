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

it('decodes already-percent-encoded HTTPS remote paths once', () => {
  const ref = parseRemoteProjectRefCandidate('https://gitlab.com/team/my%2Dapp.git')
  expect(ref?.path).toBe('team/my-app')
})

it('decodes encoded sub-group segments without touching separators', () => {
  const ref = parseRemoteProjectRefCandidate('https://gitlab.com/group/sub%20group/app.git')
  expect(ref?.path).toBe('group/sub group/app')
})

it('leaves malformed percent sequences untouched instead of throwing', () => {
  const ref = parseRemoteProjectRefCandidate('https://gitlab.com/team/my%ZZapp.git')
  expect(ref?.path).toBe('team/my%ZZapp')
})
