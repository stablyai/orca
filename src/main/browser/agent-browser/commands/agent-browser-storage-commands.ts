import type {
  BrowserCookieGetResult,
  BrowserCookieSetResult,
  BrowserCookieDeleteResult,
  BrowserCookie
} from '#shared/browser/runtime/runtime-browser-contracts'
import { agentBrowserCookieSetArguments } from '../protocol/agent-browser-cookie-set-arguments'
import { acquireElectronDebugger } from '../../cdp/debugger/electron-debugger-lease'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import { assertClipboardTextWriteWithinLimitWithYield } from '#shared/clipboard/clipboard-text'
import { AGENT_BROWSER_CLIPBOARD_WRITE_MAX_BYTES } from '../protocol/agent-browser-text-argument-budget'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'

export class AgentBrowserStorageCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'enqueueTargetedCommand' | 'execAgentBrowser' | 'requireTargetWebContents'
    >
  ) {}

  async cookieGet(
    url?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCookieGetResult> {
    if (url) {
      return this.executor.enqueueTargetedCommand(
        worktreeId,
        browserPageId,
        async (_sessionName, target) => {
          const wc = this.executor.requireTargetWebContents(target)
          // agent-browser's `cookies get` takes no URL filter and reads only the active tab's cookies.
          const { getCookiesForUrl, normalizeCookieGetUrl } =
            await import('../../cookies/browser-cookie-get-by-url')
          const normalizedUrl = normalizeCookieGetUrl(url)
          const lease = acquireElectronDebugger(wc)
          try {
            return await getCookiesForUrl(
              (method, params) => sendGuestCdpCommand(wc, method, params),
              normalizedUrl
            )
          } finally {
            lease.release()
          }
        },
        { ensureSession: false }
      )
    }
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser<BrowserCookieGetResult>(sessionName, [
        'cookies',
        'get'
      ])
    })
  }

  async cookieSet(
    cookie: Partial<BrowserCookie>,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCookieSetResult> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      const args = agentBrowserCookieSetArguments(cookie)
      return await this.executor.execAgentBrowser<BrowserCookieSetResult>(sessionName, args)
    })
  }

  async cookieDelete(
    name: string,
    domain?: string,
    url?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserCookieDeleteResult> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (_sessionName, target) => {
        const wc = this.executor.requireTargetWebContents(target)
        // agent-browser's `cookies clear` ignores filters and wipes the profile's whole cookie jar.
        const { deleteCookieByName } = await import('../../cookies/browser-cookie-delete-by-name')
        return deleteCookieByName(
          (method, params) => sendGuestCdpCommand(wc, method, params),
          name,
          {
            domain,
            url,
            pageUrl: wc.getURL()
          }
        )
      }
    )
  }

  async storageLocalGet(
    key: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, ['storage', 'local', 'get', key])
    })
  }

  async storageLocalSet(
    key: string,
    value: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, [
        'storage',
        'local',
        'set',
        key,
        value
      ])
    })
  }

  async storageLocalClear(worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, ['storage', 'local', 'clear'])
    })
  }

  async storageSessionGet(
    key: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, ['storage', 'session', 'get', key])
    })
  }

  async storageSessionSet(
    key: string,
    value: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, [
        'storage',
        'session',
        'set',
        key,
        value
      ])
    })
  }

  async storageSessionClear(worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, ['storage', 'session', 'clear'])
    })
  }

  async clipboardRead(worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, ['clipboard', 'read'])
    })
  }

  async clipboardWrite(
    text: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    await assertClipboardTextWriteWithinLimitWithYield(text, {
      maxBytes: AGENT_BROWSER_CLIPBOARD_WRITE_MAX_BYTES
    })
    return this.executor.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.executor.execAgentBrowser(sessionName, ['clipboard', 'write', text])
    })
  }
}
