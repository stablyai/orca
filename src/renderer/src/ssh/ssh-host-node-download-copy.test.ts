import { describe, expect, it } from 'vitest'
import { nodeDownloadBlockedText, nodeMirrorRecovery } from './ssh-host-node-download-copy'

describe('node download blocked recovery copy', () => {
  it('offers mirror setup when unset and points to settings when tried, including desktop-only Windows SSH failures', () => {
    const desktopOnlyUnset = {
      kind: 'relay' as const,
      reason: 'failed' as const,
      nodeDownloadBlocked: { mirror: 'unset' as const, hostDownloadSkipped: true as const }
    }
    const desktopOnlyTried = {
      kind: 'relay' as const,
      reason: 'failed' as const,
      nodeDownloadBlocked: { mirror: 'tried' as const, hostDownloadSkipped: true as const }
    }

    expect(nodeMirrorRecovery(desktopOnlyUnset, '')).toBe('offer')
    expect(nodeMirrorRecovery(desktopOnlyUnset, 'https://npmmirror.com/mirrors/node')).toBe(
      'settings'
    )
    expect(nodeMirrorRecovery(desktopOnlyTried, '')).toBe('settings')
    expect(
      nodeMirrorRecovery(
        {
          kind: 'relay',
          reason: 'failed',
          nodeDownloadBlocked: { mirror: 'unsupported', hostDownloadSkipped: true }
        },
        ''
      )
    ).toBeNull()
  })

  it('uses desktop-only wording when hostDownloadSkipped is true and dual-machine wording otherwise', () => {
    const passThrough = (_key: string, fallback: string): string => fallback

    const desktopUnset = nodeDownloadBlockedText(
      { mirror: 'unset', hostDownloadSkipped: true },
      passThrough
    )
    const desktopTried = nodeDownloadBlockedText(
      { mirror: 'tried', hostDownloadSkipped: true },
      passThrough
    )
    const desktopUnsupported = nodeDownloadBlockedText(
      { mirror: 'unsupported', hostDownloadSkipped: true },
      passThrough
    )
    const bothUnset = nodeDownloadBlockedText({ mirror: 'unset' }, passThrough)

    expect(desktopUnset).toContain('This computer couldn’t download Node.js')
    expect(desktopUnset).not.toContain('Neither this computer nor this host')
    expect(desktopTried).toContain('This computer couldn’t download Node.js')
    expect(desktopTried).not.toContain('Neither this computer nor this host')
    expect(desktopUnsupported).toContain('This computer couldn’t download Node.js')
    expect(desktopUnsupported).not.toContain('Neither this computer nor this host')
    expect(bothUnset).toContain('Neither this computer nor this host')
  })
})
