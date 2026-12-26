import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'
import type { ClientPageList } from './runtime-browser-client-page'
import {
  normalizeBrowserNavigationUrl,
  redactKagiSessionToken
} from '../../../../shared/browser/navigation/browser-url'
import type {
  InitializationOutcome,
  InitializationDisposition
} from '../../browser-host/client-pages/browser-host-page-initialization-records'
import { sameRuntimeBrowserPlacement } from '../../../../shared/browser/client-hosting/runtime-browser-placement'
import type { BrowserHostLeaseRegistry } from '../../browser-host/leases/browser-host-lease-registry'
import type { BrowserHostLeaseIdentity } from '../../browser-host/leases/browser-host-lease-records'
import type { BrowserClientHostedPageInventory } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type {
  RuntimeBrowserClientPage,
  RuntimeBrowserPageRegistry
} from './runtime-browser-page-registry'
import type { BrowserExecutionHostKeyResolution } from './runtime-browser-client-page-adoption'

/** The page an initialization is for, by identity alone: which list hears is read from the
 *  registry's record (`ClientPageList`), which an adoption has not published yet. */
export type InitializingPage = Pick<
  RuntimeBrowserClientPage,
  'browserPageId' | 'workspaceId' | 'browserProfileId' | 'placement'
>

export function admitRuntimeBrowserPageInitialization(input: {
  authority: Pick<BrowserHostLeaseRegistry, 'admitClientPageInitialization'>
  lease: BrowserHostLeaseIdentity
  pages: RuntimeBrowserPageRegistry
  page: InitializingPage
  previous?: BrowserClientHostedPageInventory
  pageHostGeneration?: number
  url: string
  deferred?: boolean
  replace?: boolean
  creationTimeoutMs?: number
  closeTimeoutMs?: number
  claim?(): void
  resolveExecutionHostKey(workspaceId: string): Promise<BrowserExecutionHostKeyResolution>
  notifyPageList(page: ClientPageList): void
  releaseUnrecoverablePage?(page: InitializingPage): void
  settled?(outcome: InitializationOutcome): void
  signal?: AbortSignal
  completed?(url?: string): void
}): InitializationDisposition {
  const { page } = input
  const isCurrent = (): boolean => {
    const current = input.pages.getPage(page.browserPageId)
    return (
      (!current && input.claim !== undefined) ||
      Boolean(
        current &&
        current.workspaceId === page.workspaceId &&
        current.browserProfileId === page.browserProfileId &&
        sameRuntimeBrowserPlacement(current.placement, page.placement)
      )
    )
  }
  return input.authority.admitClientPageInitialization(input.lease, {
    browserPageId: page.browserPageId,
    browserProfileId: page.browserProfileId,
    workspaceId: page.workspaceId,
    expected: page.placement,
    url: input.url,
    ...(input.deferred ? { deferred: true } : {}),
    replace: input.replace,
    changed: () => {
      const current = input.pages.getPage(page.browserPageId)
      if (current) {
        input.notifyPageList(current)
      }
    },
    ...(input.previous ? { previous: input.previous } : {}),
    ...(input.pageHostGeneration === undefined
      ? {}
      : { pageHostGeneration: input.pageHostGeneration }),
    signal: input.signal,
    claim: input.claim,
    closeTimeoutMs: input.closeTimeoutMs,
    creationTimeoutMs: input.creationTimeoutMs,
    isCurrent,
    resolveExecutionHostKey: async () => {
      const resolved = await input.resolveExecutionHostKey(toWireWorkspaceId(page.workspaceId))
      if (resolved.status === 'resolved') {
        return resolved.executionHostKey
      }
      if (resolved.status === 'workspace-gone' && isCurrent()) {
        input.releaseUnrecoverablePage?.(page)
      }
      return null
    },
    publish: (placement, url, executionHostKey) => {
      if (!isCurrent()) {
        throw new Error('browser_page_placement_stale')
      }
      input.pages.replaceClientPagePlacement(
        page.browserPageId,
        page.placement,
        placement,
        executionHostKey
      )
      input.notifyPageList(
        input.pages.updatePage(page.browserPageId, placement, {
          url: redactKagiSessionToken(normalizeBrowserNavigationUrl(url) ?? url),
          loading: false
        })
      )
      const published = input.pages.getPage(page.browserPageId)
      if (!published || !sameRuntimeBrowserPlacement(published.placement, placement)) {
        throw new Error('browser_page_placement_stale')
      }
    },
    completed: input.completed,
    settled: input.settled
  })
}
