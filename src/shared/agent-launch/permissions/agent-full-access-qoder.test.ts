import { describe, expect, it } from 'vitest'
import { qoderFullAccessLength } from './agent-full-access-flags'

const length = (...tokens: string[]) => qoderFullAccessLength(tokens, 0)

describe('qoderFullAccessLength', () => {
  it.each([
    [['--yolo'], 1],
    [['--YOLO'], 1],
    [['--yolo=true'], 1],
    [['--permission-mode', 'bypass_permissions'], 2],
    [['--permission-mode', 'YOLO'], 2],
    [['--permission-mode', 'bypass-permissions'], 2],
    [['--permission-mode', 'bypassPermissions'], 2],
    [['--permission-mode=bypass_permissions'], 1],
    [['--permission-mode=yolo'], 1],
    [['--permission-mode', 'accept_edits'], 0],
    [['--permission-mode', 'dont_ask'], 0],
    [['--yolo=false'], 0],
    [['--auto'], 0]
  ])('%j -> %i', (tokens, expected) => {
    expect(length(...tokens)).toBe(expected)
  })
})
