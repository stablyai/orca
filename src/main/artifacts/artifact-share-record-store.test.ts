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
import {
  getOrCreateArtifactCreateIntent,
  removeArtifactCreateIntent
} from './artifact-create-intent-store'
import { inspectArtifactSource, readConfirmedArtifact } from './artifact-update-source'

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

  async function confirmedShare(fileName = 'report.html') {
    const directory = await userDataPath()
    const path = join(directory, fileName)
    const target = { slug: 'first', shareUrl: 'https://example.invalid/a/first' }
    const auth = {
      profileId: 'local-profile',
      scope: scopeA,
      assertCurrent() {},
      assertCanSend() {},
      rateLimitReplay: { claim: () => false, assertCanReplay() {} }
    }
    const authorize = async (file: string) => file
    await writeFile(path, '<p>reviewed</p>')
    await saveArtifactShareRecord(
      auth.profileId,
      directory,
      path,
      { ...scopeA, ...target, editToken: 'test-only' },
      auth.assertCurrent
    )
    const confirmed = await inspectArtifactSource(target, auth, directory, authorize)
    if (!confirmed) {
      throw new Error('Expected the saved file to be eligible for update')
    }
    const read = () => readConfirmedArtifact(confirmed.source, auth, directory, authorize)
    return {
      directory,
      path,
      auth,
      read,
      inspect: () => inspectArtifactSource(target, auth, directory, authorize)
    }
  }

  it('blocks a confirmed update until the workspace publisher finishes recovering its create', async () => {
    const { directory, path, auth, read, inspect } = await confirmedShare()
    const key = 'interrupted-create'
    await getOrCreateArtifactCreateIntent(
      auth.profileId,
      directory,
      path,
      auth.scope,
      key,
      { content: '<p>old</p>', contentType: 'text/html', fileName: 'report.html' },
      auth.assertCurrent
    )
    await expect(read()).rejects.toThrow('The saved file or shared link changed')
    expect(await inspect()).toBeNull()
    await removeArtifactCreateIntent(auth.profileId, directory, path, auth.scope, key)
    expect((await inspect())?.source.sourceKey).toBe(path)
  })

  it.each([
    ['report.html', 'text/html'],
    ['report.mdx', 'text/markdown']
  ])('refuses to publish bytes saved after confirmation of %s', async (fileName, contentType) => {
    const { path, read } = await confirmedShare(fileName)
    expect((await read()).request).toMatchObject({
      content: '<p>reviewed</p>',
      contentType,
      fileName
    })
    await writeFile(path, '<p>private draft</p>')
    await expect(read()).rejects.toThrow('The saved file or shared link changed')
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
