import { describe, expect, it } from 'vitest'
import { effectiveProxySettings, projectIdForRepo } from './project-proxy-resolution'

describe('projectIdForRepo', () => {
  const store = {
    getProjectHostSetups: () => [
      { projectId: 'proj_a', repoId: 'repo-a' },
      { projectId: 'proj_b', repoId: 'repo-b' }
    ]
  }

  it('finds the project that owns a repo', () => {
    expect(projectIdForRepo(store, 'repo-b')).toBe('proj_b')
    expect(projectIdForRepo(store, 'repo-missing')).toBeUndefined()
    expect(projectIdForRepo(store, undefined)).toBeUndefined()
    expect(projectIdForRepo(undefined, 'repo-a')).toBeUndefined()
  })
})

describe('effectiveProxySettings', () => {
  const global = { httpProxyUrl: 'http://global.example.com:8080', httpProxyBypassRules: '' }

  it('uses the project proxy when configured and the global proxy otherwise', () => {
    expect(
      effectiveProxySettings(
        { httpProxyUrl: 'http://project.example.com:3128', httpProxyBypassRules: '' },
        global
      )
    ).toEqual({ httpProxyUrl: 'http://project.example.com:3128', httpProxyBypassRules: '' })
    expect(effectiveProxySettings(null, global)).toEqual(global)
  })
})
