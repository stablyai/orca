// The gate cache: one in-flight read per environment, a trailing refresh for a settingsChanged
// landing mid-read, and the invalidated snapshot discarded instead of published — a host that
// disables A2UI during a pending read must not leave its old `true` on the transcript.
import { describe, expect, it } from 'vitest'
import { hostA2uiSurfacesValue, readHostA2uiSurfaces } from './remote-host-a2ui-surfaces'

describe('remote host a2ui surfaces', () => {
  it('discards a snapshot a trailing refresh invalidated', async () => {
    let calls = 0
    let settleFirst: (value: { nativeChatA2uiSurfaces: boolean }) => void = () => {}
    const first = new Promise<{ nativeChatA2uiSurfaces: boolean }>((resolve) => {
      settleFirst = resolve
    })
    const reader = async (): Promise<{ nativeChatA2uiSurfaces: boolean }> => {
      calls += 1
      return calls === 1 ? first : { nativeChatA2uiSurfaces: false }
    }
    const reading = readHostA2uiSurfaces('env-1', reader)
    // The settingsChanged lands while the first read is pending: the trailing refresh is
    // scheduled, and the first read's snapshot must not publish over it.
    const trailing = readHostA2uiSurfaces('env-1', reader)
    settleFirst({ nativeChatA2uiSurfaces: true })
    await Promise.all([reading, trailing])
    expect(calls).toBe(2)
    expect(hostA2uiSurfacesValue('env-1')).toBe(false)
  })
})
