import { describe, expect, it } from 'vitest'
import {
  deriveGiteaWebBaseUrl,
  findGiteaServerForRepo,
  getGiteaServerId,
  giteaApiBaseKey,
  giteaServerHost,
  normalizeGiteaApiBaseUrl
} from './gitea-server-store'
import { parseGiteaRepoRef } from '../repository-ref'

function repoRef(remoteUrl: string): NonNullable<ReturnType<typeof parseGiteaRepoRef>> {
  const repo = parseGiteaRepoRef(remoteUrl)
  if (!repo) {
    throw new Error(`Missing test repository for ${remoteUrl}`)
  }
  return repo
}

describe('gitea server-store helpers', () => {
  it('normalizes API base URLs to the /api/v1 suffix', () => {
    expect(normalizeGiteaApiBaseUrl('https://git.example.com')).toBe(
      'https://git.example.com/api/v1'
    )
    expect(normalizeGiteaApiBaseUrl('https://git.example.com/')).toBe(
      'https://git.example.com/api/v1'
    )
    expect(normalizeGiteaApiBaseUrl('https://git.example.com/api/v1/')).toBe(
      'https://git.example.com/api/v1'
    )
  })

  it('derives the web base URL by stripping the API suffix', () => {
    expect(deriveGiteaWebBaseUrl('https://git.example.com/api/v1')).toBe('https://git.example.com')
    expect(deriveGiteaWebBaseUrl('https://git.example.com/code/api/v1')).toBe(
      'https://git.example.com/code'
    )
  })

  it('extracts a lowercase host from a server API base URL', () => {
    expect(giteaServerHost({ apiBaseUrl: 'https://Git.Example.com/api/v1' })).toBe(
      'git.example.com'
    )
    expect(giteaServerHost({ apiBaseUrl: 'not a url' })).toBeNull()
  })

  it('derives a stable, collision-resistant id per API base URL', () => {
    const id = getGiteaServerId('https://git.example.com/api/v1')
    expect(id).toHaveLength(24)
    expect(getGiteaServerId('https://git.example.com/api/v1')).toBe(id)
    expect(getGiteaServerId('https://other.example.com/api/v1')).not.toBe(id)
  })

  it('keeps the installation path case in the API base identity', () => {
    expect(giteaApiBaseKey('HTTPS://Git.Example.com/Forge/api/v1/')).toBe(
      'https://git.example.com/Forge/api/v1'
    )
    expect(giteaApiBaseKey('https://git.example.com/Forge/api/v1')).not.toBe(
      giteaApiBaseKey('https://git.example.com/forge/api/v1')
    )
    expect(giteaApiBaseKey('not a url')).toBeNull()
  })
})

describe('findGiteaServerForRepo', () => {
  const upper = { id: 'upper', apiBaseUrl: 'https://git.example.com/Forge/api/v1' }
  const lower = { id: 'lower', apiBaseUrl: 'https://git.example.com/forge/api/v1' }
  const rootOnPort = { id: 'port', apiBaseUrl: 'http://git.example.com:3000/api/v1' }

  it('matches the installation whose path case equals the remote', () => {
    const repo = repoRef('https://git.example.com/forge/team/project.git')
    expect(findGiteaServerForRepo([upper, lower], repo)?.id).toBe('lower')
  })

  it('never redirects an HTTP(S) remote to another installation on the same host', () => {
    const repo = repoRef('https://git.example.com/other/team/project.git')
    expect(findGiteaServerForRepo([upper, rootOnPort], repo)).toBeUndefined()
  })

  it('falls back to the same hostname for an SSH remote', () => {
    const repo = repoRef('git@git.example.com:team/project.git')
    expect(findGiteaServerForRepo([rootOnPort], repo)?.id).toBe('port')
  })
})
