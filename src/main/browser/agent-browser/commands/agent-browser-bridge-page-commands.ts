import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { BrowserError } from '../../browser-error'
import { agentBrowserOfflineCommand } from '../protocol/agent-browser-offline'
import { assertClipboardTextWriteWithinLimitWithYield } from '../../../../shared/clipboard/clipboard-text'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  AGENT_DOWNLOAD_REPLY_DEADLINE_MS,
  AGENT_DOWNLOAD_START_TIMEOUT_MS
} from '../../../../shared/browser/downloads/agent-download-timing'
import { AGENT_BROWSER_CLIPBOARD_WRITE_MAX_BYTES } from '../protocol/agent-browser-text-argument-budget'
import type {
  BrowserBackResult,
  BrowserReloadResult,
  BrowserStopResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { AgentBrowserBridgeSiteDisplayCommands } from './agent-browser-bridge-site-display-commands'
import { navigateWebContentsHistory } from './agent-browser-history-navigation'
import {
  answerBrowserJavaScriptDialog,
  getBrowserJavaScriptDialog
} from '../../guest-lifecycle/prompts/browser-javascript-dialogs'
import {
  cancelBrowserPasskeyRequests,
  getBrowserPasskeyRequest
} from '../../webauthn/browser-passkey-requests'
import { formatBrowserPasskeyRequest } from '../../../../shared/browser/prompts/browser-passkey-request'
import { browserGuestHasNothingToReload } from '../../../../shared/browser/guest-lifecycle/browser-guest-reloadability'
import { cancelBrowserWebAuthnAccountRequests } from '../../webauthn/browser-webauthn-account-picker'
import { captureRemoteCliBrowserRevocation } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import {
  ExpectedPageUrlGuard,
  getRequestedPageUrl
} from '../../cdp/input/browser-expected-page-url'
import { assertBrowserPasswordAgentMayRead } from '../../../browser-passwords/browser-password-agent-page-guard'

/** Keep JSON results stable across CLI payload versions. */
export type BrowserDialogAnswer = { accepted: boolean; browserPageId?: string; checkedUrl?: string }

export abstract class AgentBrowserBridgeUtilityCommands extends AgentBrowserBridgeSiteDisplayCommands {
  async setOffline(state?: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, (sessionName) =>
      this.execAgentBrowser(
        sessionName,
        agentBrowserOfflineCommand(state, this.sessions.get(sessionName)?.offline)
      )
    )
  }

  async clipboardRead(worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['clipboard', 'read'])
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
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['clipboard', 'write', text])
    })
  }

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
    this.assertCommandAdmission()
    const assertNotRevoked = captureRemoteCliBrowserRevocation()
    const target = this.resolveCommandTarget(worktreeId, browserPageId)
    const { webContentsId } = target
    assertNotRevoked(webContentsId)
    const expectedUrl = getRequestedPageUrl()
    const guard =
      expectedUrl === undefined ? null : new ExpectedPageUrlGuard(expectedUrl, target.browserPageId)
    guard?.verify(this.livePageUrls(target))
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

  async storageLocalGet(
    key: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['storage', 'local', 'get', key])
    })
  }

  async storageLocalSet(
    key: string,
    value: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['storage', 'local', 'set', key, value])
    })
  }

  async storageLocalClear(worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['storage', 'local', 'clear'])
    })
  }

  async storageSessionGet(
    key: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['storage', 'session', 'get', key])
    })
  }

  async storageSessionSet(
    key: string,
    value: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['storage', 'session', 'set', key, value])
    })
  }

  async storageSessionClear(worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, async (sessionName) => {
      return await this.execAgentBrowser(sessionName, ['storage', 'session', 'clear'])
    })
  }

  // Orca's will-download handler picks every save path, so agent-browser's own download
  // (CDP download behavior + rename) never sees the file; claim the download here instead.
  async download(
    selector: string,
    savePath: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<{ path: string }> {
    if (!path.isAbsolute(savePath)) {
      throw new BrowserError('invalid_argument', `--path must be an absolute path: ${savePath}`)
    }
    const replyDeadline = Date.now() + AGENT_DOWNLOAD_REPLY_DEADLINE_MS
    return this.enqueuePageAction(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        // The page can write a filled password into the file it hands over; replies get scrubbed,
        // a file the agent reads from disk cannot be.
        assertBrowserPasswordAgentMayRead(target.webContentsId, '`download`')
        await mkdir(path.dirname(savePath), { recursive: true })
        const claim = this.browserManager.claimNextDownload(target.webContentsId, savePath)
        try {
          await this.execAgentBrowser(sessionName, ['click', selector])
          if (!(await withTimeout(claim.started, AGENT_DOWNLOAD_START_TIMEOUT_MS, false))) {
            throw new BrowserError(
              'browser_download_not_started',
              `Clicking ${selector} did not start a download within ${AGENT_DOWNLOAD_START_TIMEOUT_MS / 1000}s.`
            )
          }
          const finished = await withTimeout(
            claim.finished,
            Math.max(0, replyDeadline - Date.now()),
            null
          )
          if (!finished) {
            throw new BrowserError(
              'browser_download_in_progress',
              `The download is still in progress and will be saved to ${savePath}.`
            )
          }
          if (finished.status !== 'completed') {
            throw new BrowserError(
              'browser_download_failed',
              finished.error ?? `The download was ${finished.status}.`
            )
          }
          return { path: savePath }
        } finally {
          claim.release()
        }
      },
      { elements: [selector] }
    )
  }

  async highlight(selector: string, worktreeId?: string, browserPageId?: string): Promise<unknown> {
    return this.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return await this.execAgentBrowser(sessionName, ['highlight', selector])
      },
      { elements: [selector] }
    )
  }

  async back(worktreeId?: string, browserPageId?: string): Promise<BrowserBackResult> {
    return this.enqueueInertAction(
      worktreeId,
      browserPageId,
      (_sessionName, target) =>
        navigateWebContentsHistory(this.getWebContents(target.webContentsId), 'back'),
      { ensureSession: false }
    )
  }

  async forward(worktreeId?: string, browserPageId?: string): Promise<BrowserBackResult> {
    return this.enqueueInertAction(
      worktreeId,
      browserPageId,
      (_sessionName, target) =>
        navigateWebContentsHistory(this.getWebContents(target.webContentsId), 'forward'),
      { ensureSession: false }
    )
  }

  // Not queued: the load it stops may be the queued command ahead of it, such as a reload.
  stop(worktreeId?: string, browserPageId?: string): BrowserStopResult {
    this.assertCommandAdmission()
    const assertNotRevoked = captureRemoteCliBrowserRevocation()
    const { webContentsId } = this.resolveCommandTarget(worktreeId, browserPageId)
    assertNotRevoked(webContentsId)
    const wc = this.getWebContents(webContentsId)
    if (!wc) {
      throw new BrowserError('browser_no_tab', 'Tab is no longer available')
    }
    wc.stop()
    return redactBrowserMetadata({ url: wc.getURL(), title: wc.getTitle() })
  }

  async reload(
    worktreeId?: string,
    browserPageId?: string,
    { ignoreCache = false }: { ignoreCache?: boolean } = {}
  ): Promise<BrowserReloadResult> {
    // Reload directly because a process swap can destroy the helper session mid-command.
    return this.enqueueInertAction(worktreeId, browserPageId, async (_sessionName, target) => {
      const wc = this.getWebContents(target.webContentsId)
      if (!wc) {
        throw new BrowserError('browser_no_tab', 'Tab is no longer available')
      }
      if (browserGuestHasNothingToReload({ url: wc.getURL(), loading: wc.isLoading() })) {
        throw new BrowserError(
          'browser_error',
          'Nothing to reload: this page never finished loading. Navigate to its URL instead.'
        )
      }
      if (ignoreCache) {
        wc.reloadIgnoringCache()
      } else {
        wc.reload()
      }
      await new Promise<void>((resolve) => {
        let settled = false
        let fallbackTimer: ReturnType<typeof setTimeout> | null = null

        const finish = (): void => {
          if (settled) {
            return
          }
          settled = true
          wc.removeListener('did-finish-load', onFinish)
          wc.removeListener('did-fail-load', onFail)
          if (fallbackTimer) {
            clearTimeout(fallbackTimer)
            fallbackTimer = null
          }
          resolve()
        }
        const onFinish = (): void => finish()
        const onFail = (): void => finish()

        wc.on('did-finish-load', onFinish)
        wc.on('did-fail-load', onFail)
        // Clear this timer on load to release WebContents and listeners promptly.
        fallbackTimer = setTimeout(finish, 10_000)
        if (typeof fallbackTimer.unref === 'function') {
          fallbackTimer.unref()
        }
      })
      // did-fail-load also ends the wait; the page then shows an error document, not a reload.
      const loadError = this.browserManager.getBrowserPageLoadError(target.browserPageId)
      if (loadError) {
        throw new BrowserError(
          'browser_error',
          `Reload failed: ${loadError.description} (${loadError.code})`
        )
      }
      return redactBrowserMetadata({ url: wc.getURL(), title: wc.getTitle() })
    })
  }
}
