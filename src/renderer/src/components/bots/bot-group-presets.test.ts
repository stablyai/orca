import { describe, expect, it } from 'vitest'
import { hasBotGroupPreset, parseBotGroupPresets } from './bot-group-presets'

describe('parseBotGroupPresets', () => {
  it('keeps only well-formed presets and survives bad storage', () => {
    const good = { id: 'a', name: 'Frontend', botKeys: ['local:1', 'runtime:x:2'] }
    expect(parseBotGroupPresets(JSON.stringify([good]))).toEqual([good])
    expect(
      parseBotGroupPresets(
        JSON.stringify([good, null, { id: 'b', name: 'x', botKeys: [1] }, { id: 'c', name: 'y' }])
      )
    ).toEqual([good])
    expect(parseBotGroupPresets('{not json')).toEqual([])
    expect(parseBotGroupPresets('{"id":"a"}')).toEqual([])
    expect(parseBotGroupPresets(null)).toEqual([])
  })

  it('treats the same name and bots in any order as a saved preset', () => {
    const presets = [{ id: 'a', name: 'Crew', botKeys: ['local:1', 'local:2'] }]
    expect(hasBotGroupPreset(presets, 'Crew', ['local:2', 'local:1'])).toBe(true)
    expect(hasBotGroupPreset(presets, 'Crew', ['local:1'])).toBe(false)
    expect(hasBotGroupPreset(presets, 'Crew', ['local:1', 'local:2', 'local:3'])).toBe(false)
    expect(hasBotGroupPreset(presets, 'Other', ['local:1', 'local:2'])).toBe(false)
  })
})
