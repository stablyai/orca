import { describe, expect, it } from 'vitest'
import { readBotAvatarApng } from './bot-avatar-apng'
import { createPlaybackBudget } from './bot-avatar-playback-budget'

// Synthetic 2×2 RGBA. Red canvas, then a green right column (a delta frame).
const animated =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAACAAAAAgAAAAAAAAAAAAEABQAA4wibPQAAABFJREFUeJxj+M/A8B+EGWAMAEfKB/lnWW63AAAAGmZjVEwAAAABAAAAAQAAAAIAAAABAAAAAAABAAUAABqjKIAAAAAUZmRBVAAAAAJ4nGNg+M/wnwFEAAAR+AP9xwThJgAAAABJRU5ErkJggg=='

describe('uploaded bot PNGs', () => {
  it('recognizes a delta frame on both platforms', () => {
    expect(readBotAvatarApng(animated, 'android')).toEqual({ pixels: 4 })
    expect(readBotAvatarApng(animated, 'ios')).toEqual({ pixels: 4 })
  })

  it('keeps an independent red poster for ImageIO instead of showing the final green frame', () => {
    const separatePoster =
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACGFjVEwAAAACAAAAAPONk3AAAAARSURBVHicY/jPwPAfhBlgDABHygf5Z1lutwAAABpmY1RMAAAAAAAAAAIAAAACAAAAAAAAAAAAAQAFAADjCJs9AAAAFGZkQVQAAAABeJxjYGD4/x+CoQwAP9IH+YWamskAAAAaZmNUTAAAAAIAAAACAAAAAgAAAAAAAAAAAAEABQAADp5I1AAAABJmZEFUAAAAA3icY2D4D4UwBgBDzgf5Z5P8MQAAAABJRU5ErkJggg=='
    expect(readBotAvatarApng(separatePoster, 'android')).toEqual({ pixels: 4 })
    expect(readBotAvatarApng(separatePoster, 'ios')).toEqual({
      poster:
        'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII='
    })
    const bytes = atob(separatePoster)
    const start = bytes.indexOf('IDAT') - 4
    const empty = atob('AAAAAElEQVQ1rwYe')
    const noPoster = btoa(bytes.slice(0, start) + empty + bytes.slice(bytes.indexOf('fcTL') - 4))
    expect(readBotAvatarApng(noPoster, 'android')).toBeNull()
    expect(readBotAvatarApng(noPoster, 'ios')).toBeNull()
  })

  it('keeps a partial first animation frame out of the Android bitmap pool', () => {
    // Separate poster, then a one-column frame followed by the full canvas.
    const growing =
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACGFjVEwAAAACAAAAAPONk3AAAAARSURBVHicY/jPwPAfhBlgDABHygf5Z1lutwAAABpmY1RMAAAAAAAAAAEAAAACAAAAAAAAAAAAAQAUAQBEoeWSAAAAFGZkQVQAAAABeJxjYGj4/58BRAAAFXoE/SqJ89IAAAAaZmNUTAAAAAIAAAACAAAAAgAAAAAAAAAAAAEAFAEACmGw0gAAABRmZEFUAAAAA3icY2Bo+P8fjGEMAFLSCfnZ8vMZAAAAAElFTkSuQmCC'
    expect(readBotAvatarApng(growing, 'android')).toBeNull()
  })

  it('accepts empty fdAT fragments only when sequenced with actual frame data', () => {
    const bytes = atob(animated)
    const start = bytes.indexOf('fdAT') - 4
    const replace = (data: string) =>
      readBotAvatarApng(btoa(bytes.slice(0, start) + data + bytes.slice(-12)), 'android')
    const empty2 = atob('AAAABGZkQVQAAAAC68bPTQ==')
    const empty3 = atob('AAAABGZkQVQAAAADnMH/2w==')
    const data2 = bytes.slice(start, -12)
    const data3 = atob('AAAAFGZkQVQAAAADeJxjYPjP8J8BRAAAEfgD/UCiKmU=')
    expect(replace(empty2 + data3)).toEqual({ pixels: 4 })
    expect(replace(data2 + empty3)).toEqual({ pixels: 4 })
    expect(replace(empty2 + empty3)).toBeNull()
    expect(replace(data2 + empty2)).toBeNull()
  })

  it('requires consecutive IDAT fragments even when one is empty', () => {
    const bytes = atob(animated)
    const start = bytes.indexOf('IDAT') - 4
    const empty = atob('AAAAAElEQVQ1rwYe')
    const text = atob('AAAABXRFWHRUYWcAQaj49zc=')
    const insert = (data: string) =>
      readBotAvatarApng(btoa(bytes.slice(0, start) + data + bytes.slice(start)), 'ios')
    expect(insert(empty)).toEqual({ pixels: 4 })
    expect(insert(empty + text)).toBeNull()
  })

  it('never mistakes acTL inside a text chunk for an animation', () => {
    const still =
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADHRFWHRDb21tZW50AGFjVEzG7PoNAAAAEUlEQVR4nGP4z8DwH4QZYAwAR8oH+WdZbrcAAAAASUVORK5CYII='
    expect(readBotAvatarApng(still, 'android')).toBeNull()
  })

  it('keeps truncated chunks, broken sequencing and out-of-canvas frames on the still path', () => {
    const bytes = atob(animated)
    const corrupt = (at: number) => btoa(bytes.slice(0, at) + '\xff' + bytes.slice(at + 1))
    expect(readBotAvatarApng(animated.slice(0, -16), 'android')).toBeNull()
    expect(readBotAvatarApng(corrupt(bytes.indexOf('acTL') - 4), 'ios')).toBeNull()
    expect(readBotAvatarApng(corrupt(bytes.indexOf('fdAT') + 4), 'android')).toBeNull()
    expect(readBotAvatarApng(corrupt(bytes.lastIndexOf('fcTL') + 16), 'ios')).toBeNull()
  })

  it('does not give released pixels to a row that scrolled away while waiting', () => {
    const reserve = createPlaybackBudget(8)
    const playing = new Set<string>()
    const enter = (id: string, pixels: number) => {
      const leave = reserve(pixels, () => playing.add(id))
      return () => {
        playing.delete(id)
        leave?.()
      }
    }
    const leaveFirst = enter('first', 6)
    const leaveQueued = enter('queued', 4)
    enter('too large', 9)
    const leaveNext = enter('next', 4)
    enter('small', 2)
    expect(playing).toEqual(new Set(['first', 'small']))
    leaveQueued()
    expect(playing).toEqual(new Set(['first', 'small']))
    leaveFirst()
    expect(playing).toEqual(new Set(['next', 'small']))
    enter('last', 4)
    leaveFirst()
    expect(playing).toEqual(new Set(['next', 'small']))
    leaveNext()
    expect(playing).toEqual(new Set(['last', 'small']))
  })
})
