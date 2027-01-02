import { describe, expect, it } from 'vitest'
import { createDraftRelease } from './create-draft-release.mjs'

const API = 'https://api.github.com/repos/o/r'
const COMMIT = 'a'.repeat(40)
const DRAFT = { id: 7, tag_name: 'v1.2.0', draft: true }

/** The draft is published just as the generated notes are written over its body. */
async function publishDuringPatch({ publishedBody, bodyBeforeRollback }) {
  let body = publishedBody
  const patches = []
  const answers = {
    [`${API}/releases?per_page=100&page=1`]: () => [{ ...DRAFT, body: 'older, from the list' }],
    [`${API}/git/ref/tags/v1.2.0`]: () => ({
      ref: 'refs/tags/v1.2.0',
      object: { sha: COMMIT, type: 'commit' }
    }),
    [`${API}/git/commits/${COMMIT}`]: () => ({ sha: COMMIT, parents: [] }),
    [API]: () => ({ default_branch: 'main' }),
    [`${API}/releases/generate-notes`]: () => ({ name: 'v1.2.0', body: 'generated' }),
    [`${API}/releases/7`]: (options) => {
      if (options.method === 'PATCH') {
        patches.push(JSON.parse(options.body))
        body = patches.at(-1).body
      } else if (patches.length > 0) {
        body = bodyBeforeRollback ?? body
      }
      return { ...DRAFT, draft: patches.length === 0, body }
    }
  }
  const error = await createDraftRelease({
    repo: 'o/r',
    tag: 'v1.2.0',
    token: 'fake',
    targetCommitish: COMMIT,
    sourceSha: COMMIT,
    releaseWindowsArm64: true,
    fetchImpl: async (url, options) => ({ ok: true, json: async () => answers[url](options) }),
    log: () => {}
  }).catch((caught) => caught)
  return { message: error.message, patches, body }
}

const WRITE_NOTES = { body: 'generated', target_commitish: 'main' }

describe('a release published while its notes are written', () => {
  it('gets its published body back', async () => {
    expect(await publishDuringPatch({ publishedBody: 'by hand' })).toEqual({
      message:
        'Release v1.2.0 was published while notes were patched; restored its published body and left the generated notes unapplied.',
      patches: [WRITE_NOTES, { body: 'by hand' }],
      body: 'by hand'
    })
  })

  it('keeps a newer edit', async () => {
    expect(
      await publishDuringPatch({ publishedBody: 'by hand', bodyBeforeRollback: 'newer' })
    ).toEqual({
      message:
        'Release v1.2.0 was published and its body changed again while notes were patched; leaving the newer body in place.',
      patches: [WRITE_NOTES],
      body: 'newer'
    })
  })

  it('needs no rollback when the body was already the same', async () => {
    expect(await publishDuringPatch({ publishedBody: 'generated' })).toEqual({
      message: 'Release v1.2.0 was published while notes were patched; its body is unchanged.',
      patches: [WRITE_NOTES],
      body: 'generated'
    })
  })
})
