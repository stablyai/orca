import { describe, expect, it } from 'vitest'
import { nativeChatImageReservationKey } from './native-chat-image-reservation'

const runtimeContext = {
  target: { kind: 'local' as const },
  worktreeId: 'repo::/work/a',
  worktreePath: '/work/a'
}

function key(
  rawSrc: string | undefined,
  overrides: Partial<Parameters<typeof nativeChatImageReservationKey>[0]> = {}
): string | null {
  return nativeChatImageReservationKey({
    rawSrc,
    sessionId: 'session-1',
    runtimeContext,
    pathBase: '/work/a/pkg',
    protocol: 'https:',
    ...overrides
  })
}

describe('nativeChatImageReservationKey', () => {
  it('never reserves for sources without a stable scoped identity', () => {
    expect(key(undefined)).toBeNull()
    expect(key('data:image/png;base64,AAAA')).toBeNull()
    expect(key('blob:https://app.test/7f0c')).toBeNull()
    expect(key('https://github.com/user-attachments/assets/1234')).toBeNull()
    expect(key('./shot.png', { runtimeContext: null })).toBeNull()
    expect(key(`./${'a'.repeat(1100)}.png`)).toBeNull()
  })

  it('separates the same relative source across folders, worktrees and sessions', () => {
    const base = key('./shot.png')
    expect(base).not.toBeNull()
    expect(key('./shot.png', { pathBase: '/work/a/other' })).not.toBe(base)
    expect(
      key('./shot.png', {
        runtimeContext: { ...runtimeContext, worktreePath: '/work/b' }
      })
    ).not.toBe(base)
    expect(key('./shot.png', { sessionId: 'session-2' })).not.toBe(base)
    // An absolute source does not depend on the folder relative paths resolve against.
    expect(key('/work/a/shot.png', { pathBase: '/elsewhere' })).toBe(key('/work/a/shot.png'))
  })

  it('gives protocol-relative sources a scheme only on web pages', () => {
    expect(key('//cdn.test/a.png', { protocol: 'https:' })).toBe(key('https://cdn.test/a.png'))
    expect(key('//cdn.test/a.png', { protocol: 'http:' })).toBe(
      key('http://cdn.test/a.png', { protocol: 'http:' })
    )
    expect(key('//cdn.test/a.png', { protocol: 'file:' })).not.toBe(key('https://cdn.test/a.png'))
  })
})
