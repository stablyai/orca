import { describe, expect, it, vi } from 'vitest'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  encodeWindowOwnershipPayload
} from '../../../shared/window-ownership/window-claims'
import type { AppWindowEntry } from '../app-window-registry'
import { WindowListMetadataStore } from './window-list-metadata'
import {
  createDesktopStatusBarVisibilitySource,
  isAnyWindowStatusBarVisible,
  windowSupportsStatusBar
} from './window-status-bar-visibility'

const WS_CLAIM = { kind: 'workspace' as const, hostId: 'local' as const, workspaceKey: 'r::/w1' }
const BOT_CLAIM = {
  kind: 'bot' as const,
  hostId: 'local' as const,
  homeWorkspaceKey: 'folder:bot-1',
  botId: 'bot-1'
}
const EMPTY_VIEW = { activeWorkspace: null, activeRepoId: null }

const payloadOf = (claims: (typeof WS_CLAIM | typeof BOT_CLAIM)[]) =>
  encodeWindowOwnershipPayload({ v: WINDOW_OWNERSHIP_PAYLOAD_VERSION, claims, view: EMPTY_VIEW })

describe('window status bar visibility for mixed windows', () => {
  it('follows live bot claims on workspace and bot windows and notifies on payload change', () => {
    expect(windowSupportsStatusBar('main')).toBe(true)
    expect(windowSupportsStatusBar('project')).toBe(true)
    expect(windowSupportsStatusBar('tab')).toBe(false)
    expect(windowSupportsStatusBar('workspace')).toBe(false)
    expect(windowSupportsStatusBar('bot')).toBe(true)
    expect(windowSupportsStatusBar('workspace', payloadOf([WS_CLAIM, BOT_CLAIM]))).toBe(true)
    expect(windowSupportsStatusBar('workspace', payloadOf([WS_CLAIM]))).toBe(false)
    expect(windowSupportsStatusBar('bot', payloadOf([WS_CLAIM]))).toBe(false)

    const metadata = new WindowListMetadataStore()
    const onChanged = vi.fn()
    const source = createDesktopStatusBarVisibilitySource(metadata)
    const unsubscribe = source.onChanged(onChanged)
    const fakeEntry = (kind: 'workspace' | 'bot', windowKey: string) =>
      ({
        windowKey,
        kind,
        window: { isDestroyed: () => false }
      }) as unknown as AppWindowEntry

    // Workspace window starts without bots -> hidden; adding a bot turns polling on and notifies.
    metadata.seed('ws-1', { statusBarVisible: true })
    onChanged.mockClear()
    expect(
      isAnyWindowStatusBarVisible(false, {
        fullWindows: () => [fakeEntry('workspace', 'ws-1')],
        windowUIStore: metadata
      })
    ).toBe(false)

    metadata.setPayload('ws-1', payloadOf([WS_CLAIM, BOT_CLAIM]))
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(
      isAnyWindowStatusBarVisible(false, {
        fullWindows: () => [fakeEntry('workspace', 'ws-1')],
        windowUIStore: metadata
      })
    ).toBe(true)

    // Removing the last bot from a bot window disables polling and notifies.
    metadata.seed('bot-1', { statusBarVisible: true })
    onChanged.mockClear()
    metadata.setPayload('bot-1', payloadOf([WS_CLAIM]))
    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(
      isAnyWindowStatusBarVisible(false, {
        fullWindows: () => [fakeEntry('bot', 'bot-1')],
        windowUIStore: metadata
      })
    ).toBe(false)

    unsubscribe()
  })
})
