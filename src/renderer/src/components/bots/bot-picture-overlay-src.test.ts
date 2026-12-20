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
      botPictureOverlaySrc({ key: graceV1, fresh: staleAda, shownSrc: 'GRACE_TILE', failed: null })
    ).toBe('GRACE_TILE')
    expect(
      botPictureOverlaySrc({ key: graceV1, fresh: staleAda, shownSrc: null, failed: null })
    ).toBeNull()
    // Same bot, newer upload version while its read is pending.
    expect(
      botPictureOverlaySrc({ key: adaV2, fresh: staleAda, shownSrc: null, failed: null })
    ).toBeNull()
  })

  it('a settled null fresh read overrides the previously displayed source', () => {
    const adaV2 = botPictureSourceKey('local', 'ada', 'v2')
    // The new version settled with no picture (or a failed read): fall back to
    // nothing, never keep showing the previous source tile picture.
    expect(
      botPictureOverlaySrc({
        key: adaV2,
        fresh: { key: adaV2, src: null },
        shownSrc: 'PREVIOUS_PICTURE',
        failed: null
      })
    ).toBeNull()
  })

  it('this source settled fresh read wins, and its pending tile picture shows meanwhile', () => {
    const adaV1 = botPictureSourceKey('local', 'ada', 'v1')
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: { key: adaV1, src: 'FRESH_PICTURE' },
        shownSrc: 'TILE_PICTURE',
        failed: null
      })
    ).toBe('FRESH_PICTURE')
    expect(
      botPictureOverlaySrc({ key: adaV1, fresh: null, shownSrc: 'TILE_PICTURE', failed: null })
    ).toBe('TILE_PICTURE')
  })
})
