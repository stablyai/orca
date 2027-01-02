import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/commands/browser-command-contracts'
import type { BrowserCommandName } from '../runtime/browser/commands/browser-command-arguments'
import {
  resolveBrowserPageIdFromTabBar,
  type BrowserTabBarEntry
} from '../runtime/browser/tabs/browser-tab-listing'
import type { BrowserPageAnnotation } from '#shared/browser/element-grab/browser-grab-types'

type Host = Required<RuntimeBrowserCommandHost>
type Lookup = 'resolveBrowserWorkspace' | 'resolveWorkspaceSelector'
export type BrowserHostSnapshot = {
  runtimeId: string
  workspace?: {
    selector: string
    lookup: Lookup
    value?: Awaited<ReturnType<Host[Lookup]>>
  }
  tabs?: BrowserTabBarEntry[]
  notes?: [string, BrowserPageAnnotation[]][]
}

export async function readBrowserHostSnapshot(
  host: RuntimeBrowserCommandHost,
  command: BrowserCommandName,
  params: unknown,
  livePages: ReadonlyMap<string, unknown> | undefined,
  signal: AbortSignal,
  hostedAutomation = false
): Promise<BrowserHostSnapshot> {
  if (command.startsWith('browserProfile')) {
    return { runtimeId: host.getRuntimeId() }
  }
  const target = isPlainRecord(params) ? params : {}
  const selector = typeof target.worktree === 'string' ? target.worktree : undefined
  const lookup =
    command === 'browserTabCreate' ||
    command === 'browserTabList' ||
    command === 'browserTabCurrent' ||
    command === 'browserTabAnnotations' ||
    command === 'browserTabSwitch' ||
    (command === 'browserTabClose' && !target.page)
      ? 'resolveBrowserWorkspace'
      : 'resolveWorkspaceSelector'
  const snapshot: BrowserHostSnapshot = { runtimeId: host.getRuntimeId() }
  if (
    selector &&
    command === 'browserTabCreate' &&
    isPlainRecord(target.placement) &&
    target.placement.kind === 'thisDevice'
  ) {
    // The desktop checks caller eligibility before resolving local or paired workspaces.
    snapshot.workspace = { selector, lookup }
    return snapshot
  }
  const value = selector
    ? await waitForPromiseWithSignal(host[lookup](selector), signal)
    : undefined
  const page = typeof target.page === 'string' ? target.page : undefined
  // These answers include the page's position in the full tab list.
  const needsList =
    command === 'browserTabSwitch' ||
    command === 'browserTabShow' ||
    command === 'browserTabAnnotations' ||
    command === 'browserScreencast'
  if (selector && value) {
    const { id, repoId, hostId } = value
    snapshot.workspace = { selector, lookup, value: { id, repoId, hostId } }
  }
  if (
    command === 'browserTabCreate' ||
    (!selector && !needsList && page && (livePages?.has(page) || hostedAutomation))
  ) {
    if (hostedAutomation) {
      snapshot.tabs = []
    }
    return snapshot
  }
  const bar = host.readBrowserTabBar?.(value?.id) ?? []
  const pageId = page ? resolveBrowserPageIdFromTabBar(bar, page) : undefined
  const selected = pageId ? bar.filter((tab) => tab.browserPageId === pageId) : bar
  snapshot.tabs = needsList ? bar : selected
  if (command === 'browserTabAnnotations') {
    const pages = pageId ? selected.slice(0, 1) : selected
    snapshot.notes = pages.map(({ browserPageId }) => [
      browserPageId,
      host.readBrowserPageAnnotations?.(browserPageId) ?? []
    ])
  }
  return snapshot
}

type Question =
  | Lookup
  | 'ownerWindowKeyForBrowserTarget'
  | 'retireRuntimeOwnedBrowserSessionTab'
  | 'hasStartableBrowserTab'
  | 'markHeadlessBrowserSessionTabActive'
  | 'resolveBrowserNetworkExecutionHost'
export type BrowserHostQuestion = {
  [K in Question]: { name: K; args: Parameters<Host[K]> }
}[Question]

export async function answerBrowserHostQuestion(
  host: RuntimeBrowserCommandHost,
  params: unknown
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the desktop end of the private control port asks host questions.
  const question = params as BrowserHostQuestion
  switch (question.name) {
    case 'resolveWorkspaceSelector':
      return host.resolveWorkspaceSelector(...question.args)
    case 'resolveBrowserWorkspace':
      return host.resolveBrowserWorkspace(...question.args)
    case 'ownerWindowKeyForBrowserTarget':
      return host.ownerWindowKeyForBrowserTarget?.(...question.args) ?? null
    case 'retireRuntimeOwnedBrowserSessionTab':
      return host.retireRuntimeOwnedBrowserSessionTab?.(...question.args) ?? false
    case 'hasStartableBrowserTab':
      return host.serveBrowserTabs?.hasStartable(...question.args) ?? false
    case 'markHeadlessBrowserSessionTabActive':
      return host.markHeadlessBrowserSessionTabActive?.(...question.args)
    case 'resolveBrowserNetworkExecutionHost':
      return host.resolveBrowserNetworkExecutionHost(...question.args)
  }
}
