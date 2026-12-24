import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ArtifactPublisher } from './artifact-publisher'
import { saveArtifactShareRecord } from './artifact-share-record-store'

it('checks a phone create expectation after earlier source operations finish', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-artifact-publication-'))
  const auth = {
    profileId: 'local-profile',
    scope: {
      cloudUserId: 'user',
      cloudProfileId: 'cloud-profile',
      cloudOrganizationId: 'org',
      apiOrigin: 'https://share.example'
    },
    assertCurrent: () => {},
    assertCanSend: () => {},
    rateLimitReplay: { claim: () => false, assertCanReplay: () => {} }
  }
  let enter = () => {}
  let release = () => {}
  const entered = new Promise<void>((resolve) => {
    enter = resolve
  })
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const publisher = new ArtifactPublisher(path)
  const blocker = publisher.runForSource('report.md', auth, async () => {
    enter()
    await held
  })
  try {
    await entered
    const publication = publisher.publish(
      {
        sourceKey: 'report.md',
        content: '# Phone draft',
        contentType: 'text/markdown',
        fileName: 'report.md',
        expectedShareUrl: null
      },
      'unused',
      'invalid-url',
      auth,
      'phone-create'
    )
    const refused = expect(publication).rejects.toThrow('artifact_publication_changed')
    await saveArtifactShareRecord(
      auth.profileId,
      path,
      'report.md',
      {
        ...auth.scope,
        slug: 'desktop-copy',
        editToken: 'synthetic',
        shareUrl: 'https://share.example/a/desktop-copy',
        expiresAt: '2099-01-01T00:00:00.000Z'
      },
      auth.assertCurrent
    )
    release()
    await blocker
    await refused
  } finally {
    release()
    await blocker
    await rm(path, { recursive: true, force: true })
  }
})
