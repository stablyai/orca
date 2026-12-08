import { expect, it } from 'vitest'

import { parseRemoteProjectRefCandidate } from './project-ref-parser'

it('treats a Windows drive-path remote as a local path, not an scp-like host', () => {
  expect(parseRemoteProjectRefCandidate('C:/Users/me/repos/team/app.git')).toBeNull()
  expect(parseRemoteProjectRefCandidate('gitlab.example:team/app.git')?.host).toBe('gitlab.example')
})

it('decodes URL project paths once while preserving literal SCP path characters', () => {
  expect(parseRemoteProjectRefCandidate('https://gitlab.example/team/my%2Drepo.git')).toEqual({
    host: 'gitlab.example',
    path: 'team/my-repo'
  })
  expect(parseRemoteProjectRefCandidate('git@gitlab.example:team/my%2Drepo.git')).toEqual({
    host: 'gitlab.example',
    path: 'team/my%2Drepo'
  })
})
