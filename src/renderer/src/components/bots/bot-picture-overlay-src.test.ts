import { describe, expect, it } from 'vitest'
import { botPictureOverlaySrc, botPictureSourceKey } from './bot-picture-overlay-src'

describe('bot picture source keying', () => {
  it('distinguishes host, bot and upload version, and is stable for the same source', () => {
    expect(botPictureSourceKey('local', 'ada', 'v1')).toBe(
      botPictureSourceKey('local', 'ada', 'v1')
    )
    expect(botPictureSourceKey('local', 'ada', 'v1')).not.toBe(
      botPictureSourceKey('local', 'ada', 'v2')
    )
    expect(botPictureSourceKey('local', 'ada', 'v1')).not.toBe(
      botPictureSourceKey('local', 'grace', 'v1')
    )
    expect(botPictureSourceKey('local', 'ada', 'v1')).not.toBe(
      botPictureSourceKey('runtime:m4', 'ada', 'v1')
    )
  })

  it('a stale fresh read does not surface after the source switches to another bot or version', () => {
    const adaV1 = botPictureSourceKey('local', 'ada', 'v1')
    const graceV1 = botPictureSourceKey('local', 'grace', 'v1')
    const adaV2 = botPictureSourceKey('local', 'ada', 'v2')
    const staleAda = { key: adaV1, src: 'ADA_PICTURE' }
    // Switched to another bot while its read is pending: the tile picture for that
    // source shows, never the previous bot fresh read.
    expect(
      botPictureOverlaySrc({ key: graceV1, fresh: staleAda, shownSrc: 'GRACE_TILE', failed: [] })
    ).toBe('GRACE_TILE')
    expect(
      botPictureOverlaySrc({ key: graceV1, fresh: staleAda, shownSrc: null, failed: [] })
    ).toBeNull()
    // Same bot, newer upload version while its read is pending.
    expect(
      botPictureOverlaySrc({ key: adaV2, fresh: staleAda, shownSrc: null, failed: [] })
    ).toBeNull()
  })

  it('a settled null fresh read preserves the non-held tile picture for this source', () => {
    const adaV2 = botPictureSourceKey('local', 'ada', 'v2')
    // The caller passes only this version's non-held tile picture (another version's is
    // withheld): when the fresh read settles with no original, that picture stays.
    expect(
      botPictureOverlaySrc({
        key: adaV2,
        fresh: { key: adaV2, src: null },
        shownSrc: 'TILE_PICTURE',
        failed: []
      })
    ).toBe('TILE_PICTURE')
    expect(
      botPictureOverlaySrc({
        key: adaV2,
        fresh: { key: adaV2, src: null },
        shownSrc: null,
        failed: []
      })
    ).toBeNull()
  })

  it('a source that failed to load is never picked again', () => {
    const adaV1 = botPictureSourceKey('local', 'ada', 'v1')
    // The fresh original failed: fall back to the tile picture, not the failed source.
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: { key: adaV1, src: 'FRESH_PICTURE' },
        shownSrc: 'TILE_PICTURE',
        failed: [{ key: adaV1, src: 'FRESH_PICTURE' }]
      })
    ).toBe('TILE_PICTURE')
    // The tile picture itself failed: nothing is left to show, and it is not retried.
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: { key: adaV1, src: null },
        shownSrc: 'TILE_PICTURE',
        failed: [{ key: adaV1, src: 'TILE_PICTURE' }]
      })
    ).toBeNull()
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: null,
        shownSrc: 'TILE_PICTURE',
        failed: [{ key: adaV1, src: 'TILE_PICTURE' }]
      })
    ).toBeNull()
  })

  it('when both the fresh picture and the tile picture failed, nothing is left to show', () => {
    const adaV1 = botPictureSourceKey('local', 'ada', 'v1')
    const adaV2 = botPictureSourceKey('local', 'ada', 'v2')
    const bothFailed = [
      { key: adaV1, src: 'FRESH_PICTURE' },
      { key: adaV1, src: 'TILE_PICTURE' }
    ]
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: { key: adaV1, src: 'FRESH_PICTURE' },
        shownSrc: 'TILE_PICTURE',
        failed: bothFailed
      })
    ).toBeNull()
    // A new picture (a new version) is not blocked by the previous one's failures.
    expect(
      botPictureOverlaySrc({
        key: adaV2,
        fresh: { key: adaV2, src: 'NEW_PICTURE' },
        shownSrc: 'NEW_TILE',
        failed: bothFailed
      })
    ).toBe('NEW_PICTURE')
  })

  it('this source settled fresh read wins, and its pending tile picture shows meanwhile', () => {
    const adaV1 = botPictureSourceKey('local', 'ada', 'v1')
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: { key: adaV1, src: 'FRESH_PICTURE' },
        shownSrc: 'TILE_PICTURE',
        failed: []
      })
    ).toBe('FRESH_PICTURE')
    expect(
      botPictureOverlaySrc({ key: adaV1, fresh: null, shownSrc: 'TILE_PICTURE', failed: [] })
    ).toBe('TILE_PICTURE')
  })
})
