import { session, webContents } from 'electron'
import {
  isBrowserCookieImportPromptDecision,
  type BrowserCookieImportPromptAction
} from '../../../../shared/browser/prompts/browser-cookie-import-prompt'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import { isBrowserPagePromptQuiet } from '../../guest-lifecycle/prompts/browser-page-prompt-quiet'
import { hasOwnerBrowserPagePromptViewer } from '../../guest-lifecycle/prompts/browser-page-prompt-viewers'
import {
  hasBrowserPagePrompt,
  openBrowserPagePrompt
} from '../../guest-lifecycle/prompts/browser-page-prompts'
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

type ApprovalScope = {
  partition: string
  profileId: string
  browserPageId?: string
  sites: readonly string[]
  sourceKey: string
}

function checkAgentCookieApproval({
  partition,
  profileId,
  browserPageId,
  sites,
  sourceKey
}: ApprovalScope):
  | AgentCookieApprovalResult
  | { requester: Electron.WebContents; unapproved: string[] } {
  const resolvedExplicit = browserPageId ? resolvePromptRequester(browserPageId, partition) : null
  if (resolvedExplicit && 'error' in resolvedExplicit) {
    return { approved: false, reason: resolvedExplicit.error }
  }
  const unapproved = unapprovedAgentCookieSites(partition, profileId, sourceKey, sites)
  if (unapproved.length === 0) {
    return { approved: true }
  }
  const resolved = resolvedExplicit ?? resolvePromptRequester(undefined, partition)
  return 'error' in resolved
    ? { approved: false, reason: resolved.error }
    : { requester: resolved.requester, unapproved }
}

export function needsAgentCookiePromptLabel(scope: ApprovalScope): boolean {
  const resolved = checkAgentCookieApproval(scope)
  if ('approved' in resolved || isBrowserPagePromptQuiet(resolved.requester)) {
    return false
  }
  const target = browserManager.resolvePagePromptTarget(resolved.requester)
  return (
    !!target &&
    (target !== 'stream-viewers' || hasOwnerBrowserPagePromptViewer(resolved.requester.id)) &&
    !(typeof target === 'object' && target.renderer.isDestroyed()) &&
    !hasBrowserPagePrompt(resolved.requester.id, target)
  )
}

export function requestAgentCookieApproval(
  req: ApprovalScope & {
    action: BrowserCookieImportPromptAction
    sourceLabel: string
  }
): Promise<AgentCookieApprovalResult> {
  const { action, partition, profileId, sourceKey, sourceLabel } = req
  const generation = agentCookieApprovalGeneration(partition)
  const resolved = checkAgentCookieApproval(req)
  if ('approved' in resolved) {
    return Promise.resolve(resolved)
  }
  const { unapproved } = resolved
  const moreSiteCount = Math.max(0, unapproved.length - MAX_PROMPT_LISTED_SITES) || undefined
  return new Promise((resolve) => {
    const opening = openBrowserPagePrompt({
      kind: 'cookie-import',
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
        if (decision === 'allow' && agentCookieApprovalGeneration(partition) === generation) {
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
