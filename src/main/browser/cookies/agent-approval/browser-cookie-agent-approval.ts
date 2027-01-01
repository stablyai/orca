import { session, webContents } from 'electron'
import { browserCallLifetime } from '../../../runtime/rpc/callers/active-call'
import {
  isBrowserCookieImportPromptDecision,
  type BrowserCookieImportPromptAction
} from '#shared/browser/prompts/browser-cookie-import-prompt'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { hasOwnerBrowserPagePromptViewer } from '../../guest-lifecycle/prompts/browser-page-prompt-viewers'
import { openBrowserPagePrompt } from '../../guest-lifecycle/prompts/browser-page-prompts'
import {
  agentCookieApprovalGeneration,
  approveAgentCookieSites,
  unapprovedAgentCookieSites
} from './browser-cookie-agent-approval-store'

export * from './browser-cookie-agent-approval-store'

const MAX_PROMPT_LISTED_SITES = 10
const NEED_PAGE_ERROR =
  'Open a browser page in Orca so the person can approve this sign-in request (pass --page <id>).'

function resolvePromptRequester(
  browserPageId: string | undefined,
  partition: string
): { requester: Electron.WebContents } | { error: string } {
  // An unmaterialized profile has no open guest; avoid creating a StoragePartition just to reject.
  if (browserSessionRegistry.isPartitionDeferred?.(partition)) {
    return { error: NEED_PAGE_ERROR }
  }
  const targetSession = session.fromPartition(partition)
  if (browserPageId) {
    const id = browserManager.getGuestWebContentsId(browserPageId)
    const guest = id !== null ? webContents.fromId(id) : null
    if (!guest || guest.isDestroyed()) {
      return { error: NEED_PAGE_ERROR }
    }
    return guest.session === targetSession
      ? { requester: guest }
      : { error: 'That browser page belongs to a different profile.' }
  }
  for (const webContentsId of browserManager.getWebContentsIdByTabId().values()) {
    const guest = webContents.fromId(webContentsId)
    if (guest && !guest.isDestroyed() && guest.session === targetSession) {
      const target = browserManager.resolvePagePromptTarget(guest)
      if (target && (target !== 'stream-viewers' || hasOwnerBrowserPagePromptViewer(guest.id))) {
        return { requester: guest }
      }
    }
  }
  return { error: NEED_PAGE_ERROR }
}

export type AgentCookieApprovalResult = { approved: true } | { approved: false; reason: string }

export function requestAgentCookieApproval(req: {
  action: BrowserCookieImportPromptAction
  partition: string
  profileId: string
  browserPageId?: string
  sites: readonly string[]
  sourceKey: string
  sourceLabel: string
}): Promise<AgentCookieApprovalResult> {
  const { action, partition, profileId, browserPageId, sites, sourceKey, sourceLabel } = req
  const lifetime = browserCallLifetime()
  lifetime?.throwIfAborted()
  const generation = agentCookieApprovalGeneration(partition)
  const resolvedExplicit = browserPageId ? resolvePromptRequester(browserPageId, partition) : null
  if (resolvedExplicit && 'error' in resolvedExplicit) {
    return Promise.resolve({ approved: false, reason: resolvedExplicit.error })
  }
  const unapproved = unapprovedAgentCookieSites(partition, profileId, sourceKey, sites)
  if (unapproved.length === 0) {
    return Promise.resolve({ approved: true })
  }
  const resolved = resolvedExplicit ?? resolvePromptRequester(undefined, partition)
  if ('error' in resolved) {
    return Promise.resolve({ approved: false, reason: resolved.error })
  }
  const moreSiteCount = Math.max(0, unapproved.length - MAX_PROMPT_LISTED_SITES) || undefined
  return new Promise((resolve) => {
    const opening = openBrowserPagePrompt({
      kind: 'cookie-import',
      signal: lifetime,
      requester: resolved.requester,
      target: browserManager.resolvePagePromptTarget(resolved.requester),
      details: () => ({
        action,
        sites: unapproved.slice(0, MAX_PROMPT_LISTED_SITES),
        ...(moreSiteCount ? { moreSiteCount } : {}),
        sourceLabel
      }),
      coalesceKey: `cookie-import:${action}:${partition}:${profileId}:${sourceKey}:${unapproved.join(',')}`,
      parseAnswer: (v) => (isBrowserCookieImportPromptDecision(v) ? v : undefined),
      settle: (decision) => {
        if (
          !lifetime?.aborted &&
          decision === 'allow' &&
          agentCookieApprovalGeneration(partition) === generation
        ) {
          approveAgentCookieSites(partition, profileId, sourceKey, unapproved)
          resolve({ approved: true })
        } else {
          resolve({ approved: false, reason: 'The person declined the sign-in request.' })
        }
      }
    })
    if (opening !== 'prompting') {
      resolve({
        approved: false,
        reason:
          opening === 'no-window'
            ? NEED_PAGE_ERROR
            : 'Another prompt is open on this page. Try again after it closes.'
      })
    }
  })
}
