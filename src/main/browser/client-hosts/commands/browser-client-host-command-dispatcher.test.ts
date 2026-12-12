import { describe, expect, it } from 'vitest'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientHostCommandDispatcher } from './browser-client-host-command-dispatcher'

const AUTHORITY = {
  authorityRuntimeId: 'runtime-1',
  authorityEpoch: 'epoch-1',
  browserHostClientId: 'client-1',
  browserHostGeneration: 1,
  pageCommandProtocolVersion: 1 as const,
  pageReconciliationProtocolVersion: 1 as const
}

function commandEvent(
  browserPageId: string,
  pageHostGeneration: number,
  commandSequence: number,
  command: BrowserClientHostCommandEvent['command']
): BrowserClientHostCommandEvent {
  return {
    type: 'command',
    ...AUTHORITY,
    browserPageId,
    pageHostGeneration,
    commandSequence,
    commandId: `${browserPageId}-${commandSequence}`,
    command
  }
}

describe('BrowserClientHostCommandDispatcher', () => {
  it('evicts settled retired pages so opening and closing more than maxPages succeeds', async () => {
    const dispatcher = new BrowserClientHostCommandDispatcher({
      authority: AUTHORITY,
      maxPages: 3,
      handler: async (event) => ({
        status: 'completed',
        browserPageId: event.browserPageId,
        pageHostGeneration: event.pageHostGeneration
      })
    })
    try {
      for (let index = 1; index <= 6; index += 1) {
        const pageId = `page-${index}`
        const created = await dispatcher.dispatch(
          commandEvent(pageId, index, 1, {
            type: 'createPage',
            browserProfileId: 'profile-1',
            executionHostKey: 'local',
            initialUrl: 'https://example.com'
          })
        )
        expect(created.status).toBe('completed')
        const closed = await dispatcher.dispatch(
          commandEvent(pageId, index, 2, {
            type: 'closePage',
            targetAuthority: {
              authorityRuntimeId: AUTHORITY.authorityRuntimeId,
              authorityEpoch: AUTHORITY.authorityEpoch,
              browserHostClientId: AUTHORITY.browserHostClientId,
              browserHostGeneration: AUTHORITY.browserHostGeneration,
              pageHostGeneration: index
            }
          })
        )
        expect(closed.status).toBe('completed')
      }
    } finally {
      await dispatcher.close()
    }
  })

  it('does not evict a retired page when an incoming command fails admission', async () => {
    const dispatcher = new BrowserClientHostCommandDispatcher({
      authority: AUTHORITY,
      maxPages: 1,
      handler: async (event) => ({
        status: 'completed',
        browserPageId: event.browserPageId,
        pageHostGeneration: event.pageHostGeneration
      })
    })
    try {
      await dispatcher.dispatch(
        commandEvent('page-1', 1, 1, {
          type: 'createPage',
          browserProfileId: 'profile-1',
          executionHostKey: 'local',
          initialUrl: 'https://example.com'
        })
      )
      await dispatcher.dispatch(
        commandEvent('page-1', 1, 2, {
          type: 'closePage',
          targetAuthority: {
            authorityRuntimeId: AUTHORITY.authorityRuntimeId,
            authorityEpoch: AUTHORITY.authorityEpoch,
            browserHostClientId: AUTHORITY.browserHostClientId,
            browserHostGeneration: AUTHORITY.browserHostGeneration,
            pageHostGeneration: 1
          }
        })
      )
      // Rejecting a navigate before createPage must not evict page-1 or raise retiredGenerationFloor.
      expect(() =>
        dispatcher.dispatch(
          commandEvent('page-2', 2, 1, {
            type: 'navigate',
            url: 'https://example.com'
          })
        )
      ).toThrow('browser_host_command_create_required')
      // page-1 must still be present (not forgotten).
      expect(dispatcher.forgetPage('page-1', 1)).toBe(true)
    } finally {
      await dispatcher.close()
    }
  })
})
