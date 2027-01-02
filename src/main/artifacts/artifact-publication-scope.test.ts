import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ArtifactPublisher } from './artifact-publisher'
import {
  artifactPublicationScopeKey,
  assertArtifactPublicationScope
} from './artifact-publication-expectation'

it('binds an absent publication to its lookup profile, cloud identity, organization and origin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-artifact-scope-'))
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
  const expectedScopeKey = artifactPublicationScopeKey(auth)
  expect(() => assertArtifactPublicationScope(expectedScopeKey, auth)).not.toThrow()
  const changed = [
    { ...auth, profileId: 'other-local-profile' },
    { ...auth, scope: { ...auth.scope, cloudUserId: 'other-user' } },
    { ...auth, scope: { ...auth.scope, cloudProfileId: 'other-cloud-profile' } },
    { ...auth, scope: { ...auth.scope, cloudOrganizationId: 'other-org' } },
    { ...auth, scope: { ...auth.scope, apiOrigin: 'https://other.example' } }
  ]
  try {
    const publisher = new ArtifactPublisher(directory)
    for (const [index, current] of changed.entries()) {
      await expect(
        publisher.publish(
          {
            sourceKey: `report-${index}.md`,
            content: '# Approved report',
            contentType: 'text/markdown',
            fileName: 'report.md',
            expectedShareUrl: null,
            expectedScopeKey
          },
          'unused',
          'invalid-url',
          current,
          'create-request'
        )
      ).rejects.toThrow('artifact_publication_scope_changed')
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
