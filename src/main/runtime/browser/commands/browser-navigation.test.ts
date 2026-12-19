import { describe, expect, it, vi } from 'vitest'
import type { AgentBrowserBridge } from '../../../browser/agent-browser/agent-browser-bridge'
import type { BrowserBackResult } from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type {
  BrowserCommandTargetParams,
  ResolvedBrowserCommandTarget
} from './browser-command-contracts'
import { RuntimeBrowserNavigation } from './browser-navigation'

describe('RuntimeBrowserNavigation history navigation', () => {
  it.each(['back', 'forward'] as const)(
    'publishes %s to the page it navigated when the active tab changes meanwhile',
    async (direction) => {
      let activePageId = 'page-1'
      const navigated: BrowserBackResult = { url: 'https://example.com/history', title: 'History' }
      const navigate = vi.fn(async (): Promise<BrowserBackResult> => {
        activePageId = 'page-2'
        return navigated
      })
      const bridgeStub: Pick<AgentBrowserBridge, 'back' | 'forward' | 'getActivePageId'> = {
        back: direction === 'back' ? navigate : vi.fn(),
        forward: direction === 'forward' ? navigate : vi.fn(),
        getActivePageId: () => activePageId
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: history navigation reaches only back, forward and getActivePageId.
      const bridge = bridgeStub as AgentBrowserBridge
      const notifyRendererNavigation = vi.fn()
      const navigation = new RuntimeBrowserNavigation(
        { getAvailableAuthoritativeWindowId: () => 1 },
        {
          requireAgentBrowserBridge: () => bridge,
          resolveBrowserCommandTarget: async (
            params: BrowserCommandTargetParams
          ): Promise<ResolvedBrowserCommandTarget> => ({
            worktreeId: params.worktree,
            browserPageId: params.page
          }),
          notifyRendererNavigation
        }
      )
      const params = { worktree: 'wt-1' }

      const result = await (direction === 'back'
        ? navigation.browserBack(params)
        : navigation.browserForward(params))

      expect(result).toEqual(navigated)
      expect(navigate).toHaveBeenCalledWith('wt-1', undefined)
      expect(notifyRendererNavigation).toHaveBeenCalledWith(
        'page-1',
        navigated.url,
        navigated.title
      )
    }
  )
})
