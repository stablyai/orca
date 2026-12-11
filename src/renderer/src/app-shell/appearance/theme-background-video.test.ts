// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginThemeBackground } from '../../../../shared/plugins/artifacts/plugin-theme-background'
import type { syncThemeBackgroundVideo } from './theme-background-video'

const A: PluginThemeBackground = { url: 'orca-plugin-image://a/still.png', videoUrl: 'a.mp4' }
const B: PluginThemeBackground = { url: 'orca-plugin-image://b/still.png', videoUrl: 'b.mp4' }

function videoSrc(): string | null | undefined {
  return document.querySelector('.theme-background-video video')?.getAttribute('src')
}

function fireError(): void {
  const video = document.querySelector('.theme-background-video video')
  if (!video) {
    throw new Error('no video layer')
  }
  video.dispatchEvent(new Event('error'))
}

describe('syncThemeBackgroundVideo', () => {
  let sync: typeof syncThemeBackgroundVideo

  beforeEach(async () => {
    vi.resetModules()
    // Why stubbed: happy-dom does not play media.
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined)
    document.body.innerHTML = ''
    sync = (await import('./theme-background-video')).syncThemeBackgroundVideo
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps a failed video off across focus changes and retries it once another theme was picked', () => {
    sync(A, true)
    fireError()
    sync(A, false)
    sync(A, true)
    expect(videoSrc()).toBeUndefined()
    sync(B, true)
    sync(A, true)
    expect(videoSrc()).toBe('a.mp4')
  })
})
