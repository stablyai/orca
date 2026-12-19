import { describe, expect, it } from 'vitest'
import { botPictureOverlaySrc, botPictureSourceKey } from './bot-picture-overlay-src'

const adaV1 = botPictureSourceKey('local', 'ada', 'v1')
const adaV2 = botPictureSourceKey('local', 'ada', 'v2')
const graceV1 = botPictureSourceKey('local', 'grace', 'v1')
const adaRemoteV1 = botPictureSourceKey('runtime:m4', 'ada', 'v1')

describe('botPictureSourceKey', () => {
  it('distinguishes bot, host and upload version, and is stable for the same source', () => {
    expect(botPictureSourceKey('local', 'ada', 'v1')).toBe(adaV1)
    expect(new Set([adaV1, adaV2, graceV1, adaRemoteV1]).size).toBe(4)
    expect(botPictureSourceKey('local', 'ada', null)).not.toBe(adaV1)
  })
})

describe('botPictureOverlaySrc', () => {
  it('shows this source fresh read over the tile picture', () => {
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: { key: adaV1, src: 'fresh-v1' },
        shownSrc: 'tile-v1',
        failed: null
      })
    ).toBe('fresh-v1')
  })

  it('shows the tile picture for this source while its fresh read is still out', () => {
    expect(
      botPictureOverlaySrc({ key: adaV1, fresh: null, shownSrc: 'tile-v1', failed: null })
    ).toBe('tile-v1')
  })

  it('never shows a fresh read kept from another bot', () => {
    expect(
      botPictureOverlaySrc({
        key: graceV1,
        fresh: { key: adaV1, src: 'ada-v1' },
        shownSrc: null,
        failed: null
      })
    ).toBeNull()
  })

  it('never shows a fresh read kept from an earlier upload version', () => {
    expect(
      botPictureOverlaySrc({
        key: adaV2,
        fresh: { key: adaV1, src: 'ada-v1' },
        shownSrc: null,
        failed: null
      })
    ).toBeNull()
  })

  it('falls back to nothing when this source fresh read came back empty or failed', () => {
    expect(
      botPictureOverlaySrc({
        key: adaV2,
        fresh: { key: adaV2, src: null },
        shownSrc: null,
        failed: null
      })
    ).toBeNull()
  })

  it('hides a source picture that failed to load, but not another source failure', () => {
    expect(
      botPictureOverlaySrc({
        key: adaV1,
        fresh: { key: adaV1, src: 'ada-v1' },
        shownSrc: null,
        failed: { key: adaV1, src: 'ada-v1' }
      })
    ).toBeNull()
    expect(
      botPictureOverlaySrc({
        key: adaV2,
        fresh: { key: adaV2, src: 'ada-v2' },
        shownSrc: null,
        failed: { key: adaV1, src: 'ada-v2' }
      })
    ).toBe('ada-v2')
  })
})
