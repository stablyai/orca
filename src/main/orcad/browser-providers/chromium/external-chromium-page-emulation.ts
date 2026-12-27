import { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { BrowserError } from '../../../browser/browser-error'
import { PageEmulation } from '../../../browser/cdp/commands/browser-page-emulation'
import { unconfirmedAgentBrowserReply } from '../../../browser/agent-browser/protocol/agent-browser-offline'
import { agentBrowserSetMediaArguments } from '../../../browser/agent-browser/protocol/agent-browser-set-media-arguments'
import { attachExternalChromiumPageCdp, PageCdpDisconnected } from './external-chromium-page-cdp'
import type {
  AgentBrowserTab,
  ExternalChromiumBrowserSession
} from './external-chromium-browser-session'

export class ExternalChromiumPageEmulation {
  private readonly pages = new Map<string, { targetId: string; page: PageEmulation }>()

  // agent-browser's reset writes no-preference. Another session cannot restore system defaults.
  private readonly agentMedia = new Map<string, string | undefined>()

  clear(): void {
    this.agentMedia.clear()
    for (const { page } of this.pages.values()) {
      page.close()
    }
  }

  delete(id: string): void {
    this.agentMedia.delete(id)
    this.pages.get(id)?.page.close()
  }

  async set(
    browser: ExternalChromiumBrowserSession,
    tab: AgentBrowserTab | undefined,
    method: 'browserSetMedia' | 'browserSetPageEmulation',
    params: Record<string, unknown>
  ): Promise<unknown> {
    if (!tab) {
      throw new BrowserError('browser_tab_not_found', 'Browser tab is no longer available.')
    }
    const { tabId, targetId } = tab
    const current = this.pages.get(tabId)
    if (current && current.targetId !== targetId) {
      current.page.close()
    }
    let page = this.pages.get(tabId)?.page
    const legacy =
      method === 'browserSetMedia'
        ? agentBrowserSetMediaArguments(params.colorScheme, params.reducedMotion)
        : undefined
    const override = legacy?.override ?? BrowserPageEmulation.parse(params.override)
    const owner = this.agentMedia.get(tabId)
    if (owner && targetId && owner !== targetId) {
      this.agentMedia.delete(tabId)
    }
    if (legacy && (!targetId || this.agentMedia.has(tabId))) {
      return this.setAgentMedia(browser, tab, legacy.args)
    }
    if (override.kind === 'media' && this.agentMedia.has(tabId)) {
      throw new BrowserError(
        'browser_command_unavailable',
        'This tab uses agent-browser for media. Open a new tab to emulate forced colors.'
      )
    }
    if (!targetId) {
      throw new BrowserError(
        'browser_command_unavailable',
        'This browser cannot emulate settings for a single page.'
      )
    }
    try {
      if (!page) {
        const forget = (): void => {
          if (this.pages.get(tabId)?.page === page) {
            this.pages.delete(tabId)
          }
        }
        const attached = await attachExternalChromiumPageCdp(browser, browser, tabId, {
          tab,
          onClose: forget
        })
        page = new PageEmulation(attached.send, () => {
          forget()
          attached.close()
        })
        this.pages.set(tabId, { targetId, page })
      }
      return await page.set(override)
    } catch (error) {
      if (error instanceof PageCdpDisconnected && page?.hasTimeZone) {
        throw new BrowserError(
          'browser_error',
          'The DevTools connection closed and cleared this page’s overrides. Reapply the time zone and media settings.'
        )
      }
      // A live session may still apply the write or own another override.
      if (legacy && (!page || error instanceof PageCdpDisconnected)) {
        const active = (await browser.readTabs()).find((candidate) => candidate.active)
        if (active?.tabId === tabId && active.targetId === targetId) {
          return this.setAgentMedia(browser, tab, legacy.args)
        }
      }
      throw error
    }
  }

  private async setAgentMedia(
    browser: ExternalChromiumBrowserSession,
    tab: AgentBrowserTab,
    args: string[]
  ) {
    let dispatched = false
    const owner = tab.targetId ?? this.agentMedia.get(tab.tabId)
    try {
      const result = await browser.run(args, {
        onDispatch: () => {
          dispatched = true
        }
      })
      this.agentMedia.set(tab.tabId, owner)
      return result
    } catch (error) {
      if (dispatched && unconfirmedAgentBrowserReply(error)) {
        this.agentMedia.set(tab.tabId, owner)
      }
      throw error
    }
  }
}
