import type {
  BrowserPasswordAgentLoginResult,
  BrowserPasswordAgentLoginsResult
} from '../../../../shared/browser/passwords/browser-password-agent-login'
import { BrowserError } from '../../../browser/browser-error'
import type { BrowserPasswordAgentBot } from '../../../browser-passwords/browser-password-agent-access-rule'
import { getActiveRpcAgentSessionId, getActiveRpcCaller } from '../../rpc/callers/active-call'
import type {
  BrowserCommandTargetParams,
  ResolvedBrowserPageWebContents,
  RuntimeBrowserCommandHost
} from './browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from './browser-command-targets'

export const BROWSER_PASSWORD_LOGIN_UNSUPPORTED_CODE = 'browser_password_unsupported'

type PasswordLoginTargets = Pick<
  RuntimeBrowserCommandTargets,
  'resolveBrowserCommandTarget' | 'resolveBrowserPageWebContents' | 'requireAgentBrowserBridge'
>

export type BrowserPasswordLoginParams = BrowserCommandTargetParams & {
  entry?: string
  username?: string
  submit?: boolean
}

/** `orca browser logins` / `login`: saved-login sign-in for desktop tabs, values never leave main. */
export class RuntimeBrowserPasswordLogin {
  constructor(
    private readonly host: Pick<RuntimeBrowserCommandHost, 'getRuntimeBrowserPageRegistry'>,
    private readonly targets: PasswordLoginTargets
  ) {}

  private async desktopTab(
    params: BrowserCommandTargetParams
  ): Promise<ResolvedBrowserPageWebContents & { worktreeId: string | undefined }> {
    if (!params.page) {
      throw new BrowserError(
        'invalid_argument',
        'Saved-login commands need --page <browserPageId>.'
      )
    }
    // Server-hosted and remote headless pages have no Orca vault and no person at this screen.
    if (this.host.getRuntimeBrowserPageRegistry().getPage(params.page)) {
      throw new BrowserError(
        BROWSER_PASSWORD_LOGIN_UNSUPPORTED_CODE,
        'Saved logins work only in Orca desktop browser tabs. This page runs on an Orca server (headless or remote), which has no password vault.'
      )
    }
    const target = await this.targets.resolveBrowserCommandTarget(params)
    const tab = this.targets.resolveBrowserPageWebContents(target.worktreeId, target.browserPageId)
    return { ...tab, worktreeId: target.worktreeId }
  }

  async browserPasswordLogins(
    params: BrowserCommandTargetParams
  ): Promise<BrowserPasswordAgentLoginsResult> {
    const tab = await this.desktopTab(params)
    const { listBrowserPasswordLoginsForAgent } =
      await import('../../../browser-passwords/browser-password-agent-login')
    return listBrowserPasswordLoginsForAgent(tab.webContents.id)
  }

  async browserPasswordLogin(
    params: BrowserPasswordLoginParams,
    bot: BrowserPasswordAgentBot = { kind: 'owner' }
  ): Promise<BrowserPasswordAgentLoginResult> {
    if (params.entry !== undefined && params.username !== undefined) {
      throw new BrowserError('invalid_argument', 'Pass --entry or --username, not both.')
    }
    const tab = await this.desktopTab(params)
    const bridge = this.targets.requireAgentBrowserBridge()
    const { loginWithBrowserPasswordForAgent } =
      await import('../../../browser-passwords/browser-password-agent-login')
    return loginWithBrowserPasswordForAgent({
      guestWebContentsId: tab.webContents.id,
      entryId: params.entry,
      username: params.username,
      submit: params.submit === true,
      caller: getActiveRpcCaller(),
      agentSessionId: getActiveRpcAgentSessionId(),
      bot,
      networkTaint: () =>
        bridge.holdsPageNetworkState(tab.browserPageId)
          ? 'Network capture or interception is on for this tab and would record the password. Run `orca browser capture stop` / `intercept disable` first.'
          : null,
      // Why: a capture, route, screenshot or download the agent queued on this page before the
      // login ends, and shows in networkTaint, before the fill; none runs while it fills.
      inPageTurn: (work) => bridge.runInPageTurn(tab.worktreeId, tab.browserPageId, work)
    })
  }
}
