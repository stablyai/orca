import { describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_POPUP_STATE_METHOD } from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import { PreReadyPopupCloseReplayer } from './browser-client-host-popup-reconciler'

describe('PreReadyPopupCloseReplayer reclaim and stale-close handling', () => {
  it('replays a popup that was still live at ready if it closes before reclaimPage settles', async () => {
    const authority = {
      authorityRuntimeId: 'runtime-new',
      authorityEpoch: 'epoch-2',
      browserHostClientId: 'desktop-1',
      browserHostGeneration: 2,
      popupStateProtocolVersion: 1 as const
    }
    const snap10 = {
      browserPageId: 'popup-10',
      openerBrowserPageId: 'tab-1',
      openerPageHostGeneration: 1,
      revision: 2,
      url: 'http://127.0.0.1:8000/popup-10.html',
      title: 'Popup 10',
      loading: false
    }
    const send = vi.fn().mockResolvedValue({ ok: true, result: { accepted: true } })
    const replayer = new PreReadyPopupCloseReplayer(send)

    // Live at ready -> no close replayed yet.
    replayer.replayOnReady(authority, [snap10], [snap10])
    expect(send).not.toHaveBeenCalled()

    // Closed before reclaimPage settles -> replayed at reclaimed generation and cleared after ack.
    replayer.handleCommandSettled(
      authority,
      { command: { type: 'reclaimPage' }, browserPageId: 'tab-1', pageHostGeneration: 5 },
      { status: 'completed' },
      []
    )
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send).toHaveBeenCalledWith(
      BROWSER_CLIENT_POPUP_STATE_METHOD,
      expect.objectContaining({
        browserPageId: 'popup-10',
        openerPageHostGeneration: 5,
        revision: 3,
        state: 'closed'
      })
    )
    await Promise.resolve()
    send.mockClear()

    replayer.handleCommandSettled(
      authority,
      { command: { type: 'reclaimPage' }, browserPageId: 'tab-1', pageHostGeneration: 6 },
      { status: 'completed' },
      []
    )
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()
  })

  it('retries stale close rejections with bumped revision and clears benign absent rejections without looping', async () => {
    const authority = {
      authorityRuntimeId: 'runtime-new',
      authorityEpoch: 'epoch-2',
      browserHostClientId: 'desktop-1',
      browserHostGeneration: 2,
      popupStateProtocolVersion: 1 as const
    }
    const snapStale = {
      browserPageId: 'popup-20',
      openerBrowserPageId: 'tab-1',
      openerPageHostGeneration: 1,
      revision: 2,
      url: 'http://127.0.0.1:8000/popup-20.html',
      title: 'Popup 20',
      loading: false
    }
    const snapAbsent = {
      browserPageId: 'popup-21',
      openerBrowserPageId: 'tab-1',
      openerPageHostGeneration: 1,
      revision: 2,
      url: 'http://127.0.0.1:8000/popup-21.html',
      title: 'Popup 21',
      loading: false
    }
    const send = vi.fn<(...args: unknown[]) => Promise<unknown>>()
    const replayer = new PreReadyPopupCloseReplayer(send)

    // Initial ready replay (closed before ready) succeeds on transport while reclaimPage has not run yet.
    send.mockResolvedValue({ ok: true, result: { accepted: true } })
    replayer.replayOnReady(authority, [snapStale, snapAbsent], [])
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    send.mockClear()

    // On reclaimPage: popup-20 gets stale (storedRevision: 7) -> retries with rev 8 -> accepted.
    // popup-21 gets accepted: false with reason: 'absent' -> cleared without retrying.
    send
      .mockResolvedValueOnce({
        ok: true,
        result: { accepted: false, reason: 'stale', storedRevision: 7 }
      })
      .mockResolvedValueOnce({ ok: true, result: { accepted: false, reason: 'absent' } })
      .mockResolvedValueOnce({ ok: true, result: { accepted: true } })
    replayer.handleCommandSettled(
      authority,
      { command: { type: 'reclaimPage' }, browserPageId: 'tab-1', pageHostGeneration: 5 },
      { status: 'completed' },
      []
    )
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    expect(send).toHaveBeenNthCalledWith(
      1,
      BROWSER_CLIENT_POPUP_STATE_METHOD,
      expect.objectContaining({ browserPageId: 'popup-20', revision: 3, state: 'closed' })
    )
    expect(send).toHaveBeenNthCalledWith(
      2,
      BROWSER_CLIENT_POPUP_STATE_METHOD,
      expect.objectContaining({ browserPageId: 'popup-21', revision: 3, state: 'closed' })
    )
    expect(send).toHaveBeenNthCalledWith(
      3,
      BROWSER_CLIENT_POPUP_STATE_METHOD,
      expect.objectContaining({ browserPageId: 'popup-20', revision: 8, state: 'closed' })
    )
    await Promise.resolve()
    send.mockClear()

    // Both entries are now cleared; another reclaimPage sends nothing.
    replayer.handleCommandSettled(
      authority,
      { command: { type: 'reclaimPage' }, browserPageId: 'tab-1', pageHostGeneration: 6 },
      { status: 'completed' },
      []
    )
    await Promise.resolve()
    expect(send).not.toHaveBeenCalled()

    // Persistent stale rejections stop after bounded retries and retain the bumped revision.
    send.mockResolvedValue({ ok: true, result: { accepted: false, reason: 'stale' } })
    replayer.replayOnReady(authority, [snapStale], [])
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(3))
    send.mockClear()
    send.mockResolvedValueOnce({ ok: true, result: { accepted: true } })
    replayer.handleCommandSettled(
      authority,
      { command: { type: 'reclaimPage' }, browserPageId: 'tab-1', pageHostGeneration: 7 },
      { status: 'completed' },
      []
    )
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    expect(send).toHaveBeenCalledWith(
      BROWSER_CLIENT_POPUP_STATE_METHOD,
      expect.objectContaining({ browserPageId: 'popup-20', revision: 6, state: 'closed' })
    )
  })
})
