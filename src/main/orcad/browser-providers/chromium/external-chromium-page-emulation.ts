import { BrowserPageEmulation } from '#shared/rpc-contract/browser/browser-params'
import { BrowserError } from '../../../browser/browser-error'
import { PageEmulation } from '../../../browser/cdp/commands/browser-page-emulation'
import { agentBrowserSetMediaArguments } from '../../../browser/agent-browser/protocol/agent-browser-set-media-arguments'
import { attachExternalChromiumPageCdp } from './external-chromium-page-cdp'
import type {
  AgentBrowserTab,
  ExternalChromiumBrowserSession
} from './external-chromium-browser-session'

export class ExternalChromiumPageEmulation {
  private readonly pages = new Map<string, { targetId: string; page: PageEmulation }>()

  clear(): void {
    for (const { page } of this.pages.values()) {
      page.close()
    }
  }

  delete(id: string): void {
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
    const override =
      method === 'browserSetPageEmulation' ? BrowserPageEmulation.parse(params.override) : undefined
    if (!override || (override.kind === 'media' && override.forcedColors === 'reset')) {
      const { colorScheme, reducedMotion } = override ?? params
      const args = agentBrowserSetMediaArguments(colorScheme, reducedMotion)
      if (page?.media) {
        await page.set({ kind: 'media', forcedColors: 'reset' })
      }
      return browser.run(args)
    }
    if (!targetId) {
      throw new BrowserError(
        'browser_command_unavailable',
        'This browser cannot emulate settings for a single page.'
      )
    }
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
    return page.set(override)
  }
}
