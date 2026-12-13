import { describe, expect, it } from 'vitest'
import { chooseNativeChatExpanded } from './native-chat-expanded-keys'

const NO_CHOICES: ReadonlyMap<string, boolean> = new Map()
const otherTurns = Array.from({ length: 200 }, (_, index) => `other-${index}`)

describe('chooseNativeChatExpanded', () => {
  it('keeps a collapsed turn collapsed after many other turns are collapsed', () => {
    let choices = chooseNativeChatExpanded(NO_CHOICES, 'turn', false)
    for (const key of otherTurns) {
      choices = chooseNativeChatExpanded(choices, key, false)
    }
    expect(choices.get('turn')).toBe(false)
  })

  it('keeps a turn open while many other turns are opened and closed', () => {
    let choices = chooseNativeChatExpanded(NO_CHOICES, 'turn', true)
    for (const key of otherTurns) {
      choices = chooseNativeChatExpanded(choices, key, true)
      choices = chooseNativeChatExpanded(choices, key, false)
    }
    expect(choices.get('turn')).toBe(true)
  })

  it('drops the oldest open turn past the limit and leaves collapsed ones alone', () => {
    let choices = chooseNativeChatExpanded(NO_CHOICES, 'collapsed', false)
    for (const key of otherTurns.slice(0, 129)) {
      choices = chooseNativeChatExpanded(choices, key, true)
    }
    expect([...choices.values()].filter(Boolean)).toHaveLength(128)
    expect(choices.has('other-0')).toBe(false)
    expect(choices.get('other-1')).toBe(true)
    expect(choices.get('collapsed')).toBe(false)
  })
})
