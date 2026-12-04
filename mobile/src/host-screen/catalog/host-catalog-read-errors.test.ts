import { describe, expect, it } from 'vitest'
import { BridgeReplyRefusedError } from '../../mobile-web-shell/bridge/client-state/bridge-client-errors'
import {
  captureBridgeError,
  reconstructBridgeError
} from '../../mobile-web-shell/bridge/protocol/bridge-error-capture'
import { BridgeReplyUndeliverableError } from '../../mobile-web-shell/host-bridge/bridge-host-errors'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-snapshot-client'
import { catalogErrorCode, isOversizeCatalogError } from './host-catalog-read-errors'

describe('a failed workspace list read', () => {
  it('names a list too large to carry, wherever it was refused', () => {
    // The app refused to hand the reply to its page; the page sees that error rebuilt.
    const refusedByApp = reconstructBridgeError(
      captureBridgeError(new BridgeReplyUndeliverableError('reply-too-large'))
    )
    for (const error of [
      refusedByApp,
      new BridgeReplyRefusedError('reply-too-large'),
      new WorktreeCatalogReadError('reply_too_large')
    ]) {
      expect(isOversizeCatalogError(error)).toBe(true)
      expect(catalogErrorCode(error)).toBe('reply_too_large')
    }
  })

  it('keeps every other failure as it was reported', () => {
    for (const [error, code] of [
      [new BridgeReplyRefusedError('too-deep'), 'network_error'],
      [new WorktreeCatalogReadError('runtime_busy'), 'runtime_busy'],
      [new Error('socket closed'), 'network_error'],
      [new Error('Not connected: host'), null]
    ] as const) {
      expect(isOversizeCatalogError(error)).toBe(false)
      expect(catalogErrorCode(error)).toBe(code)
    }
  })
})
