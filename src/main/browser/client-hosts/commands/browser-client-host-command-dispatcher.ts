import type {
  BrowserClientHostCommandEvent,
  BrowserClientHostLeaseAuthority
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import {
  BrowserClientAutomationResult as CommandResultSchema,
  type BrowserClientAutomationResult as BrowserClientHostCommandResult
} from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import {
  assertBrowserClientHostCommandAuthority,
  snapshotBrowserClientHostLeaseAuthority
} from './browser-client-host-command-authority'
import {
  joinBrowserClientHostCommands,
  retireBrowserClientCommandPage
} from './browser-client-host-command-join'
import {
  assertNewPageCommand,
  cancelBrowserClientPageCommands,
  enqueueBrowserClientPageCommand,
  findExistingCommand,
  isBrowserClientPageBootstrapCommand,
  recordBrowserClientPageCommandResult,
  recordNewPageCommand,
  removeScheduledCommandPage,
  selectCommandPage,
  releaseBrowserClientPageInitialization,
  settleBrowserClientPageInitialization
} from './browser-client-host-command-page'
import { BrowserClientHostCommandResultCache } from './browser-client-host-command-result-cache'
import {
  type CommandHandler,
  type DispatcherOptions,
  failedCommandResult,
  findOldestRetiredPageBefore,
  type CommandRecord,
  type PageState,
  removeActiveCommandRecord,
  resolveDispatcherLimits,
  resolveCommandRecord,
  snapshotCommandEvent
} from './browser-client-host-command-state'

export class BrowserClientHostCommandDispatcher {
  private readonly authority: BrowserClientHostLeaseAuthority
  private readonly handler: CommandHandler
  private readonly acquireInitialization: DispatcherOptions['acquireInitialization']
  private readonly limits: ReturnType<typeof resolveDispatcherLimits>
  private readonly resultCache: BrowserClientHostCommandResultCache
  private readonly pages = new Map<string, PageState>()
  private readonly readyPages: PageState[] = []
  private readonly readyPageIds = new Set<string>()
  private activeCommands = 0
  private runningHandlers = 0
  private retiredGenerationFloor = 0
  private readonly closedSettlement: Promise<void>
  private resolveClosedSettlement = (): void => {}
  private closedSettlementResolved = false
  private closed = false

  constructor(options: DispatcherOptions) {
    if (options.authority.pageCommandProtocolVersion !== 1) {
      throw new Error('browser_host_command_protocol_required')
    }
    this.authority = snapshotBrowserClientHostLeaseAuthority(options.authority)
    this.handler = options.handler
    this.acquireInitialization = options.acquireInitialization
    const limits = resolveDispatcherLimits(options)
    this.limits = limits
    this.resultCache = new BrowserClientHostCommandResultCache(limits)
    this.closedSettlement = new Promise((resolve) => {
      this.resolveClosedSettlement = resolve
    })
  }

  dispatch(command: BrowserClientHostCommandEvent): Promise<BrowserClientHostCommandResult> {
    if (this.closed) {
      throw new Error('browser_host_command_dispatcher_closed')
    }
    assertBrowserClientHostCommandAuthority(this.authority, command)
    const acceptedCommand = snapshotCommandEvent(command)
    const previousPage = this.pages.get(acceptedCommand.browserPageId)
    if (
      previousPage &&
      acceptedCommand.pageHostGeneration > previousPage.generation &&
      !previousPage.retired &&
      previousPage.initialization?.isRetired()
    ) {
      return this.retirePage(previousPage.browserPageId, previousPage.generation).then((settled) =>
        settled
          ? this.dispatch(acceptedCommand)
          : failedCommandResult('browser_host_page_retirement_pending')
      )
    }
    const evictCandidate =
      !previousPage && this.pages.size >= this.limits.maxPages
        ? findOldestRetiredPageBefore(this.pages, acceptedCommand.pageHostGeneration)
        : undefined
    const admission = selectCommandPage(
      this.pages,
      this.limits.maxPages,
      this.retiredGenerationFloor,
      acceptedCommand,
      evictCandidate !== undefined
    )
    const { page } = admission
    const existing = findExistingCommand(page, acceptedCommand)
    if (existing) {
      return existing.promise
    }
    assertNewPageCommand(page, acceptedCommand)
    if (this.activeCommands >= this.limits.maxActiveCommands) {
      throw new Error('browser_host_command_capacity')
    }
    if (page.queue.length >= this.limits.maxQueuedCommandsPerPage) {
      throw new Error('browser_host_page_command_capacity')
    }
    if (acceptedCommand.command.type === 'createPage') {
      page.initialization = this.acquireInitialization?.(acceptedCommand)
    }
    if (evictCandidate) {
      this.forgetPage(evictCandidate.browserPageId, evictCandidate.generation)
    }
    admission.commit()
    recordNewPageCommand(page, acceptedCommand)
    if (previousPage && previousPage !== page) {
      previousPage.initialization?.release()
      this.resultCache.releasePage(previousPage)
    }
    const record = enqueueBrowserClientPageCommand(page, acceptedCommand)
    this.activeCommands += 1
    this.schedulePage(page)
    return record.promise
  }

  async retirePage(browserPageId: string, pageHostGeneration: number): Promise<boolean> {
    const page = this.pages.get(browserPageId)
    if (!page || page.generation !== pageHostGeneration) {
      throw new Error('browser_host_page_generation_stale')
    }
    return retireBrowserClientCommandPage(page, this.limits.joinTimeoutMs, () => {
      removeScheduledCommandPage(this.readyPages, this.readyPageIds, page)
      this.cancelPage(page, 'browser_host_command_cancelled')
    })
  }

  forgetPage(browserPageId: string, pageHostGeneration: number): boolean {
    const page = this.pages.get(browserPageId)
    if (!page || page.generation !== pageHostGeneration || !page.retired) {
      return false
    }
    this.retiredGenerationFloor = Math.max(this.retiredGenerationFloor, pageHostGeneration)
    releaseBrowserClientPageInitialization(page)
    this.resultCache.releasePage(page)
    return this.pages.delete(browserPageId)
  }

  async close(): Promise<boolean> {
    if (this.closed) {
      return this.runningHandlers === 0
    }
    this.closed = true
    this.readyPages.length = 0
    this.readyPageIds.clear()
    for (const page of this.pages.values()) {
      page.retiring = true
      this.cancelPage(page, 'browser_host_command_cancelled')
      this.resultCache.releasePage(page)
    }
    const settled = await joinBrowserClientHostCommands(
      [...this.pages.values()].flatMap((page) =>
        page.queue.flatMap((record) => (record.handlerPromise ? [record.handlerPromise] : []))
      ),
      this.limits.joinTimeoutMs
    )
    if (settled) {
      for (const page of this.pages.values()) {
        page.initialization?.release()
      }
      this.pages.clear()
      this.resultCache.clear()
    }
    this.settleClosedHandlers()
    return settled
  }

  whenClosed(): Promise<void> {
    return this.closedSettlement
  }

  private schedulePage(page: PageState): void {
    if (
      this.closed ||
      page.retiring ||
      page.retired ||
      page.queue[0]?.status !== 'queued' ||
      this.readyPageIds.has(page.browserPageId)
    ) {
      return
    }
    this.readyPageIds.add(page.browserPageId)
    this.readyPages.push(page)
    this.drain()
  }

  private drain(): void {
    while (!this.closed && this.runningHandlers < this.limits.maxConcurrentHandlers) {
      const page = this.readyPages.shift()
      if (!page) {
        return
      }
      this.readyPageIds.delete(page.browserPageId)
      const record = page.queue[0]
      if (!page.retiring && record?.status === 'queued') {
        this.startHandler(page, record)
      }
    }
  }

  private startHandler(page: PageState, record: CommandRecord): void {
    record.status = 'running'
    record.controller ??= new AbortController()
    this.runningHandlers += 1
    let finishJoin = (): void => {}
    record.handlerPromise = new Promise<void>((resolve) => {
      finishJoin = resolve
    })
    let handled: BrowserClientHostCommandResult | Promise<BrowserClientHostCommandResult>
    try {
      handled = this.handler(record.event, record.controller.signal, record.closeInitialization)
    } catch {
      handled = Promise.reject(new Error('handler failed'))
    }
    void Promise.resolve(handled)
      .then((result) => {
        const parsed = CommandResultSchema.safeParse(result)
        this.finishHandler(
          page,
          record,
          parsed.success
            ? Object.freeze(parsed.data)
            : failedCommandResult('browser_host_command_result_invalid')
        )
      })
      .catch(() =>
        this.finishHandler(page, record, failedCommandResult('browser_host_command_failed'))
      )
      .finally(finishJoin)
  }

  private finishHandler(
    page: PageState,
    record: CommandRecord,
    result: BrowserClientHostCommandResult
  ): void {
    this.runningHandlers -= 1
    if (record.status === 'running') {
      resolveCommandRecord(record, result)
      recordBrowserClientPageCommandResult(page, record.event.command, result)
    }
    record.status = 'settled'
    settleBrowserClientPageInitialization(page, record, result)
    record.controller = undefined
    record.handlerPromise = undefined
    this.removeActiveRecord(page, record)
    if (isBrowserClientPageBootstrapCommand(record.event.command) && !page.created) {
      this.cancelPage(page, 'browser_host_command_dependency_failed', true)
    }
    if (page.retiring && page.queue.length === 0) {
      page.retiring = false
      page.retired = true
    } else {
      this.schedulePage(page)
    }
    this.drain()
    if (this.closed && this.runningHandlers === 0) {
      for (const page of this.pages.values()) {
        page.initialization?.release()
      }
      this.pages.clear()
      this.resultCache.clear()
      this.settleClosedHandlers()
    }
  }

  private settleClosedHandlers(): void {
    if (!this.closed || this.runningHandlers !== 0 || this.closedSettlementResolved) {
      return
    }
    this.closedSettlementResolved = true
    this.resolveClosedSettlement()
  }

  private cancelPage(
    page: PageState,
    errorCode: string,
    preserveInitializationCleanup = false
  ): void {
    cancelBrowserClientPageCommands(page, errorCode, preserveInitializationCleanup, (record) =>
      this.removeActiveRecord(page, record)
    )
  }

  private removeActiveRecord(page: PageState, record: CommandRecord): void {
    if (removeActiveCommandRecord(page, record)) {
      this.activeCommands -= 1
      this.resultCache.record(page, record, !this.closed)
    }
  }
}
