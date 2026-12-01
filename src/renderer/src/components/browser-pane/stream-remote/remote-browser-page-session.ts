import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BrowserPageLoadingOwner } from '@/lib/browser/browser-page-loading-ownership'
import type { BrowserPageStateWriter } from '../describe-page/browser-page-types'
import '../../../../../shared/orca-profiles/constants'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../shared/browser/browser-blank-page'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { BrowserTabInfo } from '../../../../../shared/browser/runtime/runtime-browser-contracts'
import { isRemoteBrowserPageMissingError } from './remote-browser-stream-errors'
import * as pending from './remote-browser-initial-open'
import type {
  RemoteBrowserOperationToken,
  RemoteBrowserOperationTokens
} from './remote-browser-stream-tokens'

export type RemoteBrowserRpcCall = <TResult>(
  target: RuntimeClientTarget,
  method: string,
  params?: unknown,
  options?: { timeoutMs?: number; suppressFeatureInteraction?: boolean; signal?: AbortSignal }
) => Promise<TResult>

export type RemoteBrowserPageHandle = { environmentId: string; remotePageId: string }

export type RemoteBrowserPageSessionDeps = {
  tokens: RemoteBrowserOperationTokens
  callRpc: RemoteBrowserRpcCall
  getWorktreeSelector(): string
  getCurrentUrl(): string
  readCurrentObservation(): readonly unknown[]
  readStoredHandle(): RemoteBrowserPageHandle | null
  writeStoredHandle(handle: RemoteBrowserPageHandle): void
  removeStoredHandle(remotePageId: string): void
  applyTabInfo(tab: BrowserTabInfo): void
  closeMissingRemotePage(remotePageId: string | null): void
}

// Keep runtime page identity and post-input refresh separate from screencast ownership.
export class RemoteBrowserPageSession {
  private tabRefreshTimer: ReturnType<typeof setTimeout> | null = null
  private observationGeneration = 0
  private nextObservationId = 0
  private appliedObservationId = 0
  private observationAnchor: readonly unknown[] | null = null
  private loadingOwner: BrowserPageLoadingOwner | null = null

  constructor(private readonly deps: RemoteBrowserPageSessionDeps) {}

  invalidateTabInfoReads(): void {
    this.observationGeneration += 1
    this.cancelTabInfoRefresh()
  }

  private observeExternalChanges(): readonly unknown[] {
    const current = this.deps.readCurrentObservation()
    if (
      this.observationAnchor &&
      (this.observationAnchor.length !== current.length ||
        this.observationAnchor.some((value, index) => value !== current[index]))
    ) {
      this.observationGeneration += 1
      if (this.loadingOwner && current[2] !== this.loadingOwner) {
        this.loadingOwner.active = false
        this.loadingOwner = null
      }
    }
    this.observationAnchor = current
    return current
  }

  private applyObservedWrite(write: () => void): void {
    try {
      write()
    } finally {
      this.observationAnchor = this.deps.readCurrentObservation()
    }
  }

  setPageLoading(
    token: RemoteBrowserOperationToken,
    loading: boolean,
    update: BrowserPageStateWriter
  ): void {
    if (!this.deps.tokens.isCurrent(token)) {
      return
    }
    const observation = this.observeExternalChanges()
    if (!loading && (!this.loadingOwner || observation[2] !== this.loadingOwner)) {
      return
    }
    const owner = loading ? { active: true } : undefined
    this.loadingOwner = owner ?? null
    this.applyObservedWrite(() => update(token.tabId, { loading }, owner))
  }

  captureTabInfoAdmission(token: RemoteBrowserOperationToken): {
    isCurrent: () => boolean
    apply: (tab: BrowserTabInfo, onApplied?: (tab: BrowserTabInfo) => void) => boolean
  } {
    const id = ++this.nextObservationId
    const active = this.deps.tokens.isCurrent(token)
    if (active) {
      this.observeExternalChanges()
    }
    const generation = this.observationGeneration
    const isCurrent = (): boolean => {
      if (
        generation !== this.observationGeneration ||
        !active ||
        id < this.appliedObservationId ||
        !this.deps.tokens.isCurrent(token)
      ) {
        return false
      }
      this.observeExternalChanges()
      return generation === this.observationGeneration
    }
    return {
      isCurrent,
      apply: (tab, onApplied) => {
        if (!isCurrent()) {
          return false
        }
        this.applyObservedWrite(() => {
          this.deps.applyTabInfo(tab)
          this.appliedObservationId = id
          this.loadingOwner = null
          onApplied?.(tab)
        })
        return true
      }
    }
  }

  async refreshTabInfo(
    token: RemoteBrowserOperationToken,
    callbacks: {
      onApplied?: (tab: BrowserTabInfo) => void
      onError?: (error: unknown) => void
    } = {}
  ): Promise<Pick<BrowserTabInfo, 'loadError'> | null> {
    const admission = this.captureTabInfoAdmission(token)
    let tab: BrowserTabInfo | null
    try {
      tab = await this.readTabInfo(token)
    } catch (error) {
      if (!admission.isCurrent()) {
        return null
      }
      if (callbacks.onError) {
        this.applyObservedWrite(() => callbacks.onError?.(error))
        return null
      }
      throw error
    }
    return tab && admission.apply(tab, callbacks.onApplied) ? { loadError: tab.loadError } : null
  }

  async resolveNavigationPage(token: RemoteBrowserOperationToken): Promise<string | null> {
    if (!this.deps.tokens.isCurrent(token)) {
      return null
    }
    const handle = this.deps.readStoredHandle()
    if (handle?.environmentId === token.environmentId) {
      this.deps.tokens.setRemotePage(handle.remotePageId)
      return handle.remotePageId
    }
    // The command that asked has its own target, so this page is not opening the row's old address.
    return this.ensureRemotePage(token, true)
  }

  private async readTabInfo(token: RemoteBrowserOperationToken): Promise<BrowserTabInfo | null> {
    if (!this.deps.tokens.isCurrent(token) || !token.remotePageId) {
      return null
    }
    const shown = await this.deps.callRpc<{ tab: BrowserTabInfo }>(
      { kind: 'environment', environmentId: token.environmentId },
      'browser.tabShow',
      { worktree: this.deps.getWorktreeSelector(), page: token.remotePageId },
      { timeoutMs: 15_000, suppressFeatureInteraction: true }
    )
    return shown.tab
  }

  async ensureRemotePage(
    token: RemoteBrowserOperationToken,
    navigating = false
  ): Promise<string | null> {
    return (await this.ensureRemotePageWithTab(token, navigating))?.pageId ?? null
  }

  /** Like `ensureRemotePage`, returning any tab metadata already fetched so callers skip a duplicate `browser.tabShow`. */
  async ensureRemotePageWithTab(
    token: RemoteBrowserOperationToken,
    navigating = false
  ): Promise<{ pageId: string; tab: BrowserTabInfo | null } | null> {
    const { tokens } = this.deps
    if (!tokens.isCurrent(token)) {
      return null
    }
    const existingHandle = this.deps.readStoredHandle()
    if (existingHandle?.environmentId !== token.environmentId) {
      // Switch point: a frame-drawn host tab has no handle, but its row id is the host's page id.
      const adopted = ORCA_LAYOUT_OWNER_IS_MAIN ? await this.adoptHostPage(token) : undefined
      if (adopted !== undefined) {
        return adopted
      }
      const createdPageId = await this.createRemotePage(token, navigating)
      return createdPageId ? { pageId: createdPageId, tab: null } : null
    }
    tokens.setRemotePage(existingHandle.remotePageId)
    try {
      const cachedTab = await this.readTabInfo({
        ...token,
        remotePageId: existingHandle.remotePageId
      })
      return cachedTab ? { pageId: existingHandle.remotePageId, tab: cachedTab } : null
    } catch (error) {
      if (!isRemoteBrowserPageMissingError(error)) {
        throw error
      }
      this.deps.removeStoredHandle(existingHandle.remotePageId)
      if (tokens.remotePage === existingHandle.remotePageId) {
        tokens.setRemotePage(null)
      }
      if (tokens.isCurrent(token)) {
        this.deps.closeMissingRemotePage(existingHandle.remotePageId)
      }
      return null
    }
  }

  scheduleTabInfoRefresh(token: RemoteBrowserOperationToken, delayMs = 250): void {
    const { tokens } = this.deps
    if (!tokens.isCurrent(token)) {
      return
    }
    this.cancelTabInfoRefresh()
    this.tabRefreshTimer = setTimeout(() => {
      this.tabRefreshTimer = null
      if (!tokens.isCurrent(token)) {
        return
      }
      void this.refreshTabInfo(token, {
        onError: (error) => {
          if (isRemoteBrowserPageMissingError(error)) {
            this.deps.closeMissingRemotePage(token.remotePageId)
          }
        }
      })
    }, delayMs)
  }

  cancelTabInfoRefresh(): void {
    if (this.tabRefreshTimer !== null) {
      clearTimeout(this.tabRefreshTimer)
      this.tabRefreshTimer = null
    }
  }

  /** The row's own id when the host runs that page; undefined when the host has none, so create. */
  private async adoptHostPage(
    token: RemoteBrowserOperationToken
  ): Promise<{ pageId: string; tab: BrowserTabInfo } | null | undefined> {
    const { tokens } = this.deps
    const provisional = token.tabId
    const probe = { ...token, remotePageId: provisional }
    const release = (): void => {
      if (tokens.remotePage === provisional) {
        tokens.setRemotePage(null)
      }
    }
    tokens.setRemotePage(provisional)
    let tab: BrowserTabInfo | null
    try {
      // tabShow also starts a saved page the host has not opened yet.
      tab = await this.readTabInfo(probe)
      if (!tab || !tokens.isCurrent(probe)) {
        release()
        return null
      }
    } catch (error) {
      release()
      // Only a page the host truly lacks is created; a timeout must not duplicate a live page.
      if (!isRemoteBrowserPageMissingError(error)) {
        throw error
      }
      // A handle-less row has nothing to close.
      return tokens.isCurrent(token) ? undefined : null
    }
    this.deps.writeStoredHandle({ environmentId: token.environmentId, remotePageId: provisional })
    return { pageId: provisional, tab }
  }

  private async createRemotePage(
    token: RemoteBrowserOperationToken,
    navigating: boolean
  ): Promise<string | null> {
    const { tokens, callRpc, getWorktreeSelector, getCurrentUrl, writeStoredHandle } = this.deps
    const target: RuntimeClientTarget = { kind: 'environment', environmentId: token.environmentId }
    const worktree = getWorktreeSelector()
    const currentUrl = getCurrentUrl()
    const initialUrl =
      currentUrl === ORCA_BROWSER_BLANK_URL ? 'about:blank' : currentUrl || 'about:blank'
    const openingUrl = navigating ? '' : initialUrl
    return pending.trackRemoteBrowserInitialOpen(token.tabId, openingUrl, async () => {
      const { browserPageId } = await callRpc<{ browserPageId: string }>(
        target,
        'browser.tabCreate',
        { worktree, url: initialUrl },
        { timeoutMs: 30_000, suppressFeatureInteraction: true }
      )
      if (!tokens.isCurrent(token)) {
        void callRpc(
          target,
          'browser.tabClose',
          { worktree, page: browserPageId },
          { timeoutMs: 15_000, suppressFeatureInteraction: true }
        ).catch(() => {})
        return null
      }
      tokens.setRemotePage(browserPageId)
      writeStoredHandle({ environmentId: target.environmentId, remotePageId: browserPageId })
      return browserPageId
    })
  }
}
