import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  captureArtifactShareLifecycle,
  clearArtifactShareRecords,
  findArtifactUpdateSource,
  isArtifactShareLifecycleCurrent,
  saveArtifactShareRecord,
  type ArtifactShareScope
} from './artifact-share-record-store'

const createdPaths: string[] = []
const scopeA: ArtifactShareScope = {
  cloudUserId: 'user-a',
  cloudProfileId: 'cloud-a',
  cloudOrganizationId: 'org-a',
  apiOrigin: 'https://share.onorca.dev'
}

async function userDataPath(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'orca-artifact-records-'))
  createdPaths.push(path)
  return path
}

afterEach(async () => {
  await Promise.all(
    createdPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))
  )
})

describe('artifact share record store', () => {
  it('resolves only the unique current share in the selected account and organization', async () => {
    const path = await userDataPath()
    const profile = 'local-profile'
    const target = { slug: 'first', shareUrl: 'https://example.invalid/a/first' }
    const save = (key: string, slug = target.slug) =>
      saveArtifactShareRecord(
        profile,
        path,
        key,
        {
          ...scopeA,
          ...target,
          slug,
          editToken: 'test-only'
        },
        () => {}
      )
    const lookup = (scope = scopeA, url = target.shareUrl) =>
      findArtifactUpdateSource(profile, path, scope, { ...target, shareUrl: url })
    await save('/one/report.html')
    expect((await lookup())?.path).toBe('/one/report.html')
    expect(await lookup(scopeA, 'https://example.invalid/a/other')).toBeNull()
    expect(await lookup({ ...scopeA, cloudOrganizationId: 'other' })).toBeNull()
    expect(await lookup({ ...scopeA, cloudUserId: 'other' })).toBeNull()
    await save('/two/report.html')
    expect(await lookup()).toBeNull()
    await save('/one/report.html', 'second')
    expect((await lookup())?.path).toBe('/two/report.html')
    await save('/two/report.html', 'third')
    expect(await lookup()).toBeNull()
  })
  it('refuses to overwrite an unreadable existing record file', async () => {
    const path = await userDataPath()
    clearArtifactShareRecords('local-profile', path)
    const recordsPath = join(path, 'profiles', 'local-profile', 'artifact-shares.json')
    await writeFile(recordsPath, '{broken-json')

    await expect(
      saveArtifactShareRecord(
        'local-profile',
        path,
        '/repo/new.html',
        {
          ...scopeA,
          slug: 'new-artifact',
          editToken: 'new-secret',
          shareUrl: 'https://share.onorca.dev/a/new-artifact',
          expiresAt: '2099-01-01T00:00:00.000Z'
        },
        () => {}
      )
    ).rejects.toThrow(/could not be read safely/)
    expect(await readFile(recordsPath, 'utf8')).toBe('{broken-json')
  })

  it('clears an unreadable file and invalidates in-flight writes', async () => {
    const path = await userDataPath()
    clearArtifactShareRecords('local-profile', path)
    const lifecycle = captureArtifactShareLifecycle('local-profile', path)
    const recordsPath = join(path, 'profiles', 'local-profile', 'artifact-shares.json')
    await writeFile(recordsPath, '{broken-json')

    expect(() => clearArtifactShareRecords('local-profile', path)).not.toThrow()
    expect(isArtifactShareLifecycleCurrent('local-profile', path, lifecycle)).toBe(false)
    const persisted: { lifecycleNonce?: string; shares: object } = JSON.parse(
      await readFile(recordsPath, 'utf8')
    )
    expect(persisted.lifecycleNonce).toMatch(/^[0-9a-f-]{36}$/)
    expect(persisted.shares).toEqual({})
  })
})
