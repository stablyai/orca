import {
  captureRemoteCliBrowserRevocation,
  captureRemoteCliBrowserScope,
  runOutsideRemoteCliBrowserScope
} from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import {
  browserCallLifetime,
  captureActiveRpcCall,
  getActiveRpcCaller
} from '../../../runtime/rpc/callers/active-call'
import { BrowserError } from '../../browser-error'
import { getRequestedPageUrl, runExpectingPageUrl } from '../../cdp/input/browser-expected-page-url'
import { releaseHeldPageInput } from '../../cdp/input/held-page-input-release'
import { withFileChooserBlocked } from '../../cdp/input/guest-file-chooser'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import { onBrowserJavaScriptDialogOpened } from '../../guest-lifecycle/prompts/browser-javascript-dialogs'
import { runWithRemoteCliPageAdmission } from '../../routing/input-ownership/remote-cli-page-admission'
import { runWithActionEffects } from '../observation/agent-browser-action-effects'
import { AGENT_BROWSER_CLEANUP_TIMEOUT_MS } from '../session-lifecycle/agent-browser-cleanup-options'
import { ORCA_TAB_SESSION_PREFIX } from '../session-lifecycle/agent-browser-session-name'
import type { AgentBrowserSessions } from '../session-lifecycle/agent-browser-sessions'
import type { AgentPageInterceptRoutes } from '../session-lifecycle/agent-page-intercept-routes'
import type { ResolvedBrowserCommandTarget } from '../session-routing/agent-browser-command-target'
import type { AgentPageTargets } from '../session-routing/agent-page-targets'
import type { RegisteredBrowserPages } from '../session-routing/registered-browser-pages'
import type { SnapshotRefPages } from '../session-routing/snapshot-ref-pages'
import {
  assertNoJavaScriptDialog,
  dialogAnswerHint,
  quoteDialogMessage
} from './agent-browser-dialog-errors'
import {
  assertNotInterrupted,
  type EnqueueTargetedCommandOptions
} from './agent-browser-queued-command'
import type { AgentPageActionEffects } from './agent-page-action-effects'
import type { AgentPageQueues } from './agent-page-queues'

type AgentPageCommandsHost = {
  browserManager: Pick<BrowserManager, 'control' | 'getGuestWebContentsId' | 'paintHolds'>
  effects: Pick<AgentPageActionEffects, 'hostFor'>
  interceptRoutes: Pick<AgentPageInterceptRoutes, 'deliverPageCommand'>
  pages: Pick<RegisteredBrowserPages, 'getWebContents' | 'livePageUrls'>
  queues: Pick<AgentPageQueues, 'add' | 'process'>
  refPages: Pick<SnapshotRefPages, 'assertElementTargets'>
  sessions: Pick<AgentBrowserSessions, 'assertCommandAdmission' | 'destroy' | 'ensure'>
  targets: Pick<AgentPageTargets, 'resolveCommandTarget'>
}

/** Admits a command, waits its page's turn, and runs it unless access, page or a dialog stops it. */
export class AgentPageCommands {
  constructor(private readonly host: AgentPageCommandsHost) {}

  /** A command that acts on the page; an agent's gets the effects it caused added to its result. */
  enqueuePageAction<T>(
    worktreeId: string | undefined,
    browserPageId: string | undefined,
    execute: (sessionName: string, target: ResolvedBrowserCommandTarget) => Promise<T>,
    options: EnqueueTargetedCommandOptions = {}
  ): Promise<T> {
    return this.enqueueTargetedCommand(worktreeId, browserPageId, execute, {
      ...options,
      pageAction: true,
      reportEffects: options.reportEffects !== false,
      blockFileChooser: options.blockFileChooser !== false
    })
  }

  /** Navigation, pointer moves, wheel and scrolling deliver no user activation, so they open no file picker to block. */
  enqueueInertAction<T>(
    worktreeId: string | undefined,
    browserPageId: string | undefined,
    execute: (sessionName: string, target: ResolvedBrowserCommandTarget) => Promise<T>,
    options: EnqueueTargetedCommandOptions = {}
  ): Promise<T> {
    return this.enqueuePageAction(worktreeId, browserPageId, execute, {
      ...options,
      blockFileChooser: false
    })
  }

  async enqueueTargetedCommand<T>(
    worktreeId: string | undefined,
    browserPageId: string | undefined,
    execute: (sessionName: string, target: ResolvedBrowserCommandTarget) => Promise<T>,
    options: EnqueueTargetedCommandOptions = {}
  ): Promise<T> {
    this.host.sessions.assertCommandAdmission()
    const assertNotRevoked = captureRemoteCliBrowserRevocation()
    const origin = captureRemoteCliBrowserScope()
    const lifetime = browserCallLifetime()
    const revocation =
      lifetime && !origin.bridged ? { revoked: lifetime, hostRevoked: lifetime } : origin
    assertNotRevoked()
    const { browserPageId: pageId, webContentsId } = this.host.targets.resolveCommandTarget(
      worktreeId,
      browserPageId,
      options.requireScopedTarget
    )
    this.host.refPages.assertElementTargets(pageId, options, Boolean(browserPageId))
    // Fail before queueing: the turn ahead may be a command waiting on this very dialog.
    assertNoJavaScriptDialog(webContentsId, pageId, assertNotRevoked)
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${pageId}`
    const agentCommand = this.host.browserManager.control.beginAgentCommand(pageId)
    // Queued commands run under the caller ahead of them, so read this one's caller now
    // and re-enter its call, or what it marks would count as that other chat's.
    const caller = getActiveRpcCaller()
    const inThisCall = captureActiveRpcCall()
    // Decided at enqueue: a queued command runs under the caller of the command ahead of it.
    const reportEffects = options.reportEffects === true && agentCommand.agent
    // A desktop picker would activate Orca over the user's work.
    const blockFileChooser = options.blockFileChooser === true
    const expectedUrl = getRequestedPageUrl()

    // A dialog blocks the page until it is answered. A command still waiting never runs; one
    // already running answers its caller now and keeps its turn until it ends, so nothing overtakes it.
    let running = false
    // A started command ends the lease when it finishes; a dropped one when it settles.
    let started = false
    let stopWaiting = (): void => {}
    let stopWatching = (): void => {}
    return new Promise<T>((resolve, reject) => {
      const entry = {
        interrupted: false,
        execute: () => {
          stopWaiting()
          assertNotRevoked()
          const run = (): Promise<T> =>
            this.executeQueuedCommand(
              worktreeId,
              pageId,
              (session, target) => {
                const gate = (): void => assertNotRevoked(target.webContentsId)
                gate()
                assertNotInterrupted(entry)
                assertNoJavaScriptDialog(target.webContentsId, pageId, gate)
                if (target.webContentsId !== webContentsId) {
                  // The page got a replacement guest while this command waited.
                  const stopWatchingQueued = stopWatching
                  const stopWatchingTarget = watch(target.webContentsId)
                  stopWatching = () => {
                    stopWatchingQueued()
                    stopWatchingTarget()
                  }
                }
                running = true
                // The effects baseline can take seconds, so the check sits inside it, next to the action.
                const wc = blockFileChooser
                  ? this.host.pages.getWebContents(target.webContentsId)
                  : null
                // Only the input itself, so the user's own pickers work during the effects wait.
                const perform = (): Promise<T> =>
                  wc
                    ? withFileChooserBlocked(wc, () => execute(session, target), {
                        agent: agentCommand.agent
                      })
                    : execute(session, target)
                const deliver = (): Promise<T> =>
                  this.host.interceptRoutes.deliverPageCommand(session, target, options, perform)
                const guarded = (): Promise<T> =>
                  expectedUrl === undefined
                    ? deliver()
                    : runExpectingPageUrl(
                        expectedUrl,
                        target.browserPageId,
                        () => this.host.pages.livePageUrls(target),
                        deliver
                      )
                const act = (): Promise<T> =>
                  reportEffects
                    ? runWithActionEffects(
                        this.host.effects.hostFor(worktreeId, pageId, session),
                        guarded
                      )
                    : guarded()
                return origin.bridged || lifetime
                  ? this.runHostCommand(session, target.webContentsId, gate, revocation, act)
                  : act()
              },
              options
            )
          return inThisCall(() =>
            origin.run(() => {
              started = true
              return this.host.browserManager.control.runPageCommand(pageId, caller, () =>
                agentCommand.run(run)
              )
            })
          )
        },
        resolve: resolve as (value: unknown) => void,
        reject
      }
      const watch = (guestId: number): (() => void) =>
        onBrowserJavaScriptDialogOpened(guestId, (dialog) => {
          withdraw()
          entry.interrupted = true
          try {
            assertNotRevoked(guestId)
          } catch (error) {
            reject(error)
            return
          }
          const opened = `The page opened a JavaScript ${dialog.type}: ${quoteDialogMessage(dialog)}.`
          const effect = running
            ? "The command may already have taken effect, so don't repeat it."
            : 'The command did not run.'
          reject(
            new BrowserError(
              'browser_dialog_opened',
              `${opened} ${effect} ${dialogAnswerHint(dialog, pageId)}.`
            )
          )
        })
      const withdraw = this.host.queues.add(sessionName, entry)
      const waitCancel =
        lifetime && origin.revoked ? AbortSignal.any([lifetime, origin.revoked]) : lifetime
      if (waitCancel) {
        const cancel = (): void => {
          withdraw()
          try {
            assertNotRevoked()
          } catch (error) {
            reject(error)
            return
          }
          reject(waitCancel.reason)
        }
        if (waitCancel.aborted) {
          cancel()
        } else {
          waitCancel.addEventListener('abort', cancel, { once: true })
          stopWaiting = () => waitCancel.removeEventListener('abort', cancel)
        }
      }
      stopWatching = watch(webContentsId)
      void this.host.queues.process(sessionName)
    }).finally(() => {
      stopWaiting()
      stopWatching()
      if (!started) {
        agentCommand.end()
      }
    })
  }

  private async executeQueuedCommand<T>(
    worktreeId: string | undefined,
    browserPageId: string,
    execute: (sessionName: string, target: ResolvedBrowserCommandTarget) => Promise<T>,
    { ensureSession: ensure = true }: EnqueueTargetedCommandOptions
  ): Promise<T> {
    this.host.sessions.assertCommandAdmission()
    const sessionName = `${ORCA_TAB_SESSION_PREFIX}${browserPageId}`
    // A queued page may acquire a replacement guest before execution.
    const target = this.host.targets.resolveCommandTarget(worktreeId, browserPageId)
    const releaseGuest = this.host.browserManager.paintHolds.holdGuestActive(target.webContentsId)
    try {
      if (
        ensure === 'popup' ? !this.host.browserManager.getGuestWebContentsId(browserPageId) : ensure
      ) {
        await this.host.sessions.ensure(sessionName, browserPageId, target.webContentsId)
      }
      return await execute(sessionName, target)
    } finally {
      releaseGuest()
    }
  }

  /** Revocation must stop every later step of a host command. */
  private runHostCommand<T>(
    sessionName: string,
    webContentsId: number,
    gate: () => void,
    { revoked, hostRevoked }: { revoked?: AbortSignal; hostRevoked?: AbortSignal },
    execute: () => Promise<T>
  ): Promise<T> {
    return runWithRemoteCliPageAdmission(webContentsId, gate, execute, {
      revoked,
      hostRevoked,
      inPageTurn: (work) => this.enqueueDesktopPageWork(sessionName, work),
      retire: () =>
        this.host.sessions.destroy(sessionName, {
          closeTimeoutMs: AGENT_BROWSER_CLEANUP_TIMEOUT_MS,
          keepQueuedCommands: true
        }),
      releaseHeld: (release) => {
        const wc = this.host.pages.getWebContents(webContentsId)
        return wc
          ? releaseHeldPageInput(wc, release, () =>
              this.host.browserManager.control.guardUserFocusForAgentInput(webContentsId)
            )
          : Promise.resolve()
      }
    })
  }

  /** Serialize desktop cleanup with commands on the same page. */
  private enqueueDesktopPageWork(sessionName: string, work: () => Promise<void>): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.host.queues.add(sessionName, {
        execute: () => runOutsideRemoteCliBrowserScope(work),
        resolve,
        reject
      })
      void this.host.queues.process(sessionName)
    })
  }
}
