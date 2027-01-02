import { BrowserError } from '../../browser-error'
import type { BrowserSnapshotOptions } from '#shared/rpc-contract/browser/browser-observation-params'
import type {
  BrowserSnapshotResult,
  BrowserWaitResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import { agentBrowserSnapshotArgs } from '../protocol/agent-browser-snapshot-arguments'
import { runPageRead } from '../command-queue/agent-browser-page-read-lane'
import { enrichSnapshotWithDomInteractiveFallback } from '../observation/agent-browser-snapshot-dom-fallback'
import { withSnapshotAuthGuard } from '../observation/browser-auth-notice'
import { isPageTextWithheld } from '../agent-browser-withheld-page-text'
import { getBrowserPasskeyRequest } from '../../webauthn/browser-passkey-requests'
import { READ_ELEMENT_VALUE_FUNCTION } from '../../cdp/input/browser-element-functions'
import { redactBrowserMetadataGetter } from '#shared/browser/browser-metadata-redaction'
import { BROWSER_WAIT_DEFAULT_TIMEOUT_MS } from '#shared/browser/automation/browser-wait-timeout'
import {
  agentBrowserWaitArguments,
  splitAgentBrowserWait,
  type AgentBrowserWaitOptions
} from '../protocol/agent-browser-wait-arguments'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import type { AgentBrowserElementCalls } from './agent-browser-element-calls'

// Three queued waits should leave half the CLI snapshot budget for other work.
const LONG_SELECTOR_WAIT_SLICE_MS = 10_000

export class AgentBrowserPageReadCommands {
  constructor(
    private readonly executor: Pick<
      AgentBrowserCommandExecutor,
      | 'browserManager'
      | 'enqueueTargetedCommand'
      | 'ensureSession'
      | 'execAgentBrowser'
      | 'forgetDeltaBaseline'
      | 'getRegisteredPageWebContentsId'
      | 'isSessionScopedToChildFrame'
      | 'requireTargetWebContents'
      | 'resolveAuthNoticeProfile'
      | 'resolveCommandTarget'
    >,
    private readonly elementCalls: AgentBrowserElementCalls
  ) {}

  async snapshot(
    worktreeId?: string,
    browserPageId?: string,
    options: BrowserSnapshotOptions = {}
  ): Promise<BrowserSnapshotResult> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName, target) => {
        const wc = this.executor.requireTargetWebContents(target)
        // Track cross-document loads (including same-URL reloads) from before agent-browser reads the AX tree through DOM enrichment.
        let docNavigated = false
        const onDocNavigate = (): void => {
          docNavigated = true
        }
        const beforeUrl = wc.getURL()
        wc.on('did-navigate', onDocNavigate)
        let liveTarget = target
        try {
          const result = await runPageRead(target.browserPageId, async () => {
            // A process swap while the read waited its turn replaces the guest and drops its session.
            liveTarget = this.executor.resolveCommandTarget(worktreeId, target.browserPageId)
            await this.executor.ensureSession(
              sessionName,
              liveTarget.browserPageId,
              liveTarget.webContentsId
            )
            return this.executor.execAgentBrowser<BrowserSnapshotResult>(
              sessionName,
              agentBrowserSnapshotArgs(options)
            )
          })
          // The agent now holds this tree, so its next action diffs against a fresh baseline.
          this.executor.forgetDeltaBaseline(sessionName)
          // Re-check liveness and admission: the page may have closed or navigated to an unpermitted document while the snapshot ran.
          const liveWc = this.executor.requireTargetWebContents(liveTarget)
          assertRemoteCliPageAccess(liveWc.id)
          const currentUrl = liveWc.getURL()
          const currentTitle = liveWc.getTitle()
          const { snapshot, domFallback, httpStatus, authNotice } = await withSnapshotAuthGuard({
            guest: liveWc,
            url: currentUrl,
            isCurrentGuest: () =>
              this.executor.getRegisteredPageWebContentsId(liveTarget.browserPageId, worktreeId) ===
              liveWc.id,
            getHttpStatus: () =>
              this.executor.browserManager.rowState.getBrowserPageHttpStatus(
                liveTarget.browserPageId
              ),
            profile: this.executor.resolveAuthNoticeProfile(liveTarget.browserPageId),
            skipDomProbe:
              this.executor.isSessionScopedToChildFrame(sessionName) ||
              (await isPageTextWithheld({
                browserPageId: liveTarget.browserPageId,
                url: currentUrl
              })),
            run: (isCurrentDoc) =>
              enrichSnapshotWithDomInteractiveFallback(liveWc, result.snapshot, options, {
                skip:
                  this.executor.isSessionScopedToChildFrame(sessionName) ||
                  docNavigated ||
                  liveWc !== wc ||
                  currentUrl !== beforeUrl,
                isStale: () => docNavigated || !isCurrentDoc()
              })
          })
          return {
            ...result,
            snapshot,
            ...(domFallback ? { domFallback } : {}),
            browserPageId: target.browserPageId,
            url: redactKagiSessionToken(currentUrl),
            title: redactKagiSessionToken(currentTitle),
            ...(httpStatus !== undefined ? { httpStatus } : {}),
            ...(authNotice ? { authNotice } : {}),
            passkeyRequest: getBrowserPasskeyRequest(liveWc.id)
          }
        } finally {
          if (!wc.isDestroyed()) {
            wc.removeListener('did-navigate', onDocNavigate)
          }
        }
      }
    )
  }

  async get(
    what: string,
    selector?: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        if (what === 'value' && selector) {
          const target = await this.elementCalls.captureElement(sessionName, selector, {
            pointAtTarget: false
          })
          return await this.elementCalls.callElementFunction(
            sessionName,
            target,
            selector,
            'read value of',
            READ_ELEMENT_VALUE_FUNCTION
          )
        }
        const args = ['get', what]
        if (selector) {
          args.push(selector)
        }
        return redactBrowserMetadataGetter(
          what,
          await this.executor.execAgentBrowser(sessionName, args)
        )
      },
      { elements: [selector] }
    )
  }

  async is(
    what: string,
    selector: string,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<unknown> {
    return this.executor.enqueueTargetedCommand(
      worktreeId,
      browserPageId,
      async (sessionName) => {
        return await this.executor.execAgentBrowser(sessionName, ['is', what, selector])
      },
      { elements: [selector] }
    )
  }

  async wait(
    options?: AgentBrowserWaitOptions,
    worktreeId?: string,
    browserPageId?: string
  ): Promise<BrowserWaitResult> {
    const waits = splitAgentBrowserWait(options ?? {})
    const duration = options?.timeout ?? BROWSER_WAIT_DEFAULT_TIMEOUT_MS
    const isLongSelectorWait =
      Boolean(options?.selector) && duration > BROWSER_WAIT_DEFAULT_TIMEOUT_MS
    let deadline = isLongSelectorWait ? performance.now() + duration : undefined
    const timeoutError = new BrowserError(
      'browser_timeout',
      `Timed out waiting for browser condition after ${duration}ms.`
    )
    let pageId = browserPageId
    for (;;) {
      const result = await this.executor.enqueueTargetedCommand(
        worktreeId,
        pageId,
        async (sessionName, target) => {
          pageId = target.browserPageId
          if (waits.length > 1) {
            deadline ??= performance.now() + duration
          }
          for (;;) {
            const [wait] = waits
            const remaining =
              deadline === undefined ? undefined : Math.ceil(deadline - performance.now())
            if (remaining !== undefined && remaining <= 0) {
              throw timeoutError
            }
            const { args, conditionTimeoutMs, processTimeoutMs } = agentBrowserWaitArguments(
              remaining === undefined
                ? wait
                : {
                    ...wait,
                    // A load wait reports its timeout in other words, so it cannot resume.
                    timeout:
                      isLongSelectorWait && !wait.load
                        ? Math.min(remaining, LONG_SELECTOR_WAIT_SLICE_MS)
                        : remaining
                  }
            )
            try {
              const result = await this.executor.execAgentBrowser<BrowserWaitResult>(
                sessionName,
                args,
                {
                  timeoutMs: processTimeoutMs,
                  timeoutError: conditionTimeoutMs === undefined ? undefined : timeoutError
                }
              )
              waits.shift()
              if (waits.length === 0) {
                return result
              }
            } catch (error) {
              if (
                remaining === undefined ||
                !(error instanceof BrowserError) ||
                error.code !== 'browser_error' ||
                error.message !== `Wait timed out after ${conditionTimeoutMs}ms`
              ) {
                throw error
              }
              if (conditionTimeoutMs === remaining) {
                throw timeoutError
              }
              return null
            }
          }
        },
        { elements: [options?.selector] }
      )
      if (result !== null) {
        return result
      }
    }
  }
}
