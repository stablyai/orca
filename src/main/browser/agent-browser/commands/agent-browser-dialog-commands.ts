import { BrowserError } from '../../browser-error'
import {
  getBrowserPasskeyRequest,
  cancelBrowserPasskeyRequests
} from '../../webauthn/browser-passkey-requests'
import {
  answerBrowserJavaScriptDialog,
  getBrowserJavaScriptDialog
} from '../../guest-lifecycle/prompts/browser-javascript-dialogs'
import { formatBrowserPasskeyRequest } from '../../../../shared/browser/prompts/browser-passkey-request'
import { cancelBrowserWebAuthnAccountRequests } from '../../webauthn/browser-webauthn-account-picker'
import {
  ExpectedPageUrlGuard,
  getRequestedPageUrl
} from '../../cdp/input/browser-expected-page-url'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import { resolveUnqueuedTarget } from './agent-browser-unqueued-target'

/** Keep JSON results stable across CLI payload versions. */
export type BrowserDialogAnswer = { accepted: boolean; browserPageId?: string; checkedUrl?: string }

export class AgentBrowserDialogCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      'assertCommandAdmission' | 'livePageUrls' | 'resolveCommandTarget'
    >
  ) {}

  async dialogAccept(
    text?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserDialogAnswer> {
    return this.answerDialog(true, text, worktreeId, browserPageId)
  }

  async dialogDismiss(worktreeId?: string, browserPageId?: string): Promise<BrowserDialogAnswer> {
    return this.answerDialog(false, undefined, worktreeId, browserPageId)
  }

  // Not queued: the page's queued commands wait on this answer.
  private answerDialog(
    accept: boolean,
    text: string | undefined,
    worktreeId: string | undefined,
    browserPageId: string | undefined
  ): BrowserDialogAnswer {
    const target = resolveUnqueuedTarget(this.executor, worktreeId, browserPageId)
    const { webContentsId } = target
    const expectedUrl = getRequestedPageUrl()
    const guard =
      expectedUrl === undefined ? null : new ExpectedPageUrlGuard(expectedUrl, target.browserPageId)
    guard?.verify(this.executor.livePageUrls(target))
    // Chrome answers an untouched prompt with its default text.
    const promptText = text ?? getBrowserJavaScriptDialog(webContentsId)?.defaultPromptText ?? ''
    if (answerBrowserJavaScriptDialog(webContentsId, { accept, promptText })) {
      return { accepted: accept, ...guard?.withReceipt({}) }
    }
    // The page's passkey request is the dialog Chrome would show; only cancelling it is possible here.
    if (!accept && cancelBrowserPasskeyRequests(webContentsId)) {
      // A security key's account chooser belongs to the request being cancelled.
      cancelBrowserWebAuthnAccountRequests(target.browserPageId)
      return { accepted: false, ...guard?.withReceipt({}) }
    }
    const passkeyRequest = getBrowserPasskeyRequest(webContentsId)
    throw new BrowserError(
      'browser_no_dialog',
      passkeyRequest
        ? `No JavaScript dialog is open on this page. ${formatBrowserPasskeyRequest(passkeyRequest.origin, `orca dialog dismiss --page ${target.browserPageId}`)}`
        : 'No JavaScript dialog is open on this page'
    )
  }
}
