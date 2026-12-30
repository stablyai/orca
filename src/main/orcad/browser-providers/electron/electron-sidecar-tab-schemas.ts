import { z } from 'zod'
import type { RuntimeMobileSessionBrowserTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const CertificateFailure = lazyZodSchema(() =>
  z.object({ browserPageId: z.string() }).passthrough().nullable().optional()
)

const SidecarCertificateFailureSchema = lazyZodSchema(() =>
  z.object({
    challengeId: z.string(),
    browserPageId: z.string(),
    errorCode: z.number().nullable(),
    error: z.string(),
    origin: z.string(),
    displayHost: z.string(),
    canProceed: z.boolean(),
    observedAt: z.number()
  })
)

export function parseSidecarCertificateFailure(
  raw: unknown
): ElectronSidecarPage['certificateFailure'] {
  const parsed = raw === null ? null : SidecarCertificateFailureSchema.safeParse(raw)
  return parsed === null ? null : parsed.success ? parsed.data : undefined
}

export const ElectronSidecarTabSchema = lazyZodSchema(() =>
  z
    .object({
      browserPageId: z.string(),
      index: z.number().optional(),
      active: z.boolean().optional(),
      certificateFailure: CertificateFailure,
      openerBrowserPageId: z.string().optional(),
      worktreeId: z.string().nullable().optional()
    })
    .passthrough()
)

export const ElectronSidecarResultSchema = lazyZodSchema(() =>
  z
    .object({
      browserPageId: z.string().optional(),
      sourceBrowserPageId: z.string().optional(),
      tab: ElectronSidecarTabSchema.optional(),
      worktreeId: z.string().nullable().optional()
    })
    .passthrough()
)

export const SidecarBrowserPageResult = lazyZodSchema(() =>
  z.object({ browserPageId: z.string() }).passthrough()
)
export const SidecarBrowserCloseResult = lazyZodSchema(() =>
  z.object({ closed: z.boolean() }).passthrough()
)
export const SidecarBrowserTabListResult = lazyZodSchema(() =>
  z.object({ tabs: z.array(ElectronSidecarTabSchema) }).passthrough()
)

export type ElectronSidecarTab = z.infer<typeof ElectronSidecarTabSchema>

export type ElectronSidecarPage = {
  readonly publicPageId: string
  readonly sidecarPageId: string
  readonly worktreeId?: string
  /** Set on a popup window: the page that opened it, where the agent returns when it closes. */
  readonly openerPublicPageId?: string
  url: string
  title: string
  profileId?: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  faviconUrl?: string | null
  loadError?: RuntimeMobileSessionBrowserTab['loadError']
  certificateFailure?: RuntimeMobileSessionBrowserTab['certificateFailure']
}

export type ElectronSidecarPageMetaPatch = Partial<
  Pick<
    ElectronSidecarPage,
    | 'url'
    | 'title'
    | 'profileId'
    | 'loading'
    | 'canGoBack'
    | 'canGoForward'
    | 'faviconUrl'
    | 'loadError'
    | 'certificateFailure'
  >
>

type SidecarRewriteLookup = {
  publicPageId(sidecarPageId: string): string
  projectedWorktreeId(
    sidecarPageId: string | undefined,
    reported: string | null | undefined
  ): string | null
  projectedActive?(sidecarPageId: string, reported: boolean | undefined): boolean | undefined
}

export function rewriteSidecarTab(
  tab: ElectronSidecarTab,
  lookup: SidecarRewriteLookup
): ElectronSidecarTab {
  const active = lookup.projectedActive?.(tab.browserPageId, tab.active)
  return {
    ...tab,
    browserPageId: lookup.publicPageId(tab.browserPageId),
    worktreeId: lookup.projectedWorktreeId(tab.browserPageId, tab.worktreeId),
    ...(active !== undefined ? { active } : {}),
    ...(tab.openerBrowserPageId
      ? { openerBrowserPageId: lookup.publicPageId(tab.openerBrowserPageId) }
      : {}),
    ...(tab.certificateFailure
      ? {
          certificateFailure: {
            ...tab.certificateFailure,
            browserPageId: lookup.publicPageId(tab.certificateFailure.browserPageId)
          }
        }
      : {})
  }
}

export function rewriteSidecarResult(result: unknown, lookup: SidecarRewriteLookup): unknown {
  const parsed = ElectronSidecarResultSchema.safeParse(result)
  if (!parsed.success) {
    return result
  }
  const rewritten = { ...parsed.data }
  if ('worktreeId' in rewritten) {
    rewritten.worktreeId = lookup.projectedWorktreeId(rewritten.browserPageId, rewritten.worktreeId)
  }
  if (rewritten.browserPageId) {
    rewritten.browserPageId = lookup.publicPageId(rewritten.browserPageId)
  }
  if (rewritten.sourceBrowserPageId) {
    rewritten.sourceBrowserPageId = lookup.publicPageId(rewritten.sourceBrowserPageId)
  }
  if (rewritten.tab) {
    rewritten.tab = rewriteSidecarTab(rewritten.tab, lookup)
  }
  return rewritten
}
