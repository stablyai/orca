import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { createDnrRequestState } from '../declarative-net-request/request-state'
import type { DnrHostAccess } from '../declarative-net-request/matching/extension-matcher'
import type { DnrRequestAction } from '../declarative-net-request/matching/ruleset-matcher'
import {
  DNR_REQUEST_METHODS,
  DNR_RESOURCE_TYPES,
  type DnrResourceType
} from '../declarative-net-request/rule-compilation/rule-types'
import { BrowserExtensionApiError } from '../api-runtime/browser-extension-namespace-registry'
import type { DnrExtensionRules } from '../declarative-net-request/session/browser-extension-dnr-extension-rules'
import { DNR_ERRORS } from '../declarative-net-request/session/browser-extension-dnr-limits'

export const testMatchRequestSchema = lazyZodSchema(() =>
  z
    .object({
      url: z.string(),
      initiator: z.string().optional(),
      method: z.enum(DNR_REQUEST_METHODS).optional(),
      type: z.enum(DNR_RESOURCE_TYPES),
      tabId: z.number().int().optional(),
      responseHeaders: z.record(z.string(), z.array(z.string())).optional(),
      topUrl: z.string().optional()
    })
    .loose()
)

type DnrTestMatchHostRequest = {
  url: string
  initiator: string | null
  tabId: number
  type: DnrResourceType
}

type DnrTestMatchOptions = {
  hostPermissionsAlwaysRequired?: boolean | (() => boolean)
}

function parseUrl(raw: string, error: string): URL {
  try {
    return new URL(raw)
  } catch {
    throw new BrowserExtensionApiError(error)
  }
}

// Node reports "null" for chrome-extension: origins, while Chromium keeps the scheme and extension id.
function parseUrlOrigin(url: URL): string {
  const target = url.protocol === 'blob:' ? (URL.parse(url.pathname) ?? url) : url
  if (target.protocol === 'chrome-extension:' && target.hostname) {
    return `chrome-extension://${target.hostname.toLowerCase()}`
  }
  return url.origin
}

function matchedRule(action: DnrRequestAction): { ruleId: number; rulesetId: string } {
  return { ruleId: action.rule.ruleId, rulesetId: action.rule.rulesetId }
}

/**
 * testMatchOutcome: this extension's rules alone against a made-up request, combined across the
 * two stages as Chrome does. Indexes are shared, so the throwaway engine only adds lookup tables.
 */
export async function testDnrMatchOutcome(
  rules: DnrExtensionRules,
  request: z.infer<typeof testMatchRequestSchema>,
  hostAccess: (request: DnrTestMatchHostRequest) => DnrHostAccess,
  options: DnrTestMatchOptions = {}
): Promise<{ matchedRules: { ruleId: number; rulesetId: string }[] }> {
  const url = parseUrl(request.url, DNR_ERRORS.invalidTestUrl)
  const initiator =
    request.initiator === undefined
      ? null
      : parseUrlOrigin(parseUrl(request.initiator, DNR_ERRORS.invalidTestInitiator))
  if (request.tabId !== undefined && request.tabId < -1) {
    throw new BrowserExtensionApiError(DNR_ERRORS.invalidTestTabId)
  }
  const topFrameOrigin =
    request.topUrl === undefined
      ? null
      : parseUrlOrigin(parseUrl(request.topUrl, DNR_ERRORS.invalidTestTopUrl))
  const info = {
    url: url.href,
    method: request.method ?? 'get',
    type: request.type,
    initiator,
    tabId: request.tabId ?? -1,
    topFrameOrigin
  }
  return rules.enqueue(async () => {
    const [{ DnrEngine }, { compareActions }] = await Promise.all([
      import('../declarative-net-request/engine'),
      import('../declarative-net-request/matching/ruleset-matcher')
    ])
    const engine = new DnrEngine()
    const extensionId = rules.extension.id
    const hostPermissionsAlwaysRequired =
      typeof options.hostPermissionsAlwaysRequired === 'function'
        ? options.hostPermissionsAlwaysRequired()
        : options.hostPermissionsAlwaysRequired === true
    engine.setExtension(extensionId, { installTime: 0, hostPermissionsAlwaysRequired })
    for (const { source, built, disabledRuleIds } of rules.attachedRulesets()) {
      engine.setRuleset(extensionId, source, built.index)
      if (source.kind === 'static') {
        engine.setDisabledStaticRuleIds(extensionId, source.id, disabledRuleIds)
      }
    }
    const state = createDnrRequestState()
    let cachedAccess: DnrHostAccess | undefined
    const evaluateOptions = { hostAccess: () => (cachedAccess ??= hostAccess(info)) }
    const before = engine.evaluateBeforeRequest(info, state, evaluateOptions).actions
    if (!request.responseHeaders || isIntercepted(before)) {
      return { matchedRules: before.map(matchedRule) }
    }
    const after = engine.evaluateHeadersReceived(
      info,
      request.responseHeaders,
      state,
      evaluateOptions
    ).actions
    const allowPriority = state.allowByExtension.get(extensionId)?.indexPriority ?? 0
    const outcome = combineStages(before, after, allowPriority, compareActions)
    return { matchedRules: outcome.map(matchedRule) }
  })
}

/** The outcome of both stages, in TestMatchOutcomeFunction's order of checks. */
function combineStages(
  before: DnrRequestAction[],
  after: DnrRequestAction[],
  allowPriority: number,
  compareActions: (left: DnrRequestAction, right: DnrRequestAction) => number
): DnrRequestAction[] {
  const kept = before.filter((action) => action.indexPriority >= allowPriority)
  if (kept.length === 0 || isIntercepted(after)) {
    return after
  }
  if (after.length === 0) {
    return kept
  }
  if (isAllow(kept[0])) {
    return after
  }
  if (isAllow(after[0])) {
    return kept
  }
  return [...kept, ...after].sort((left, right) => compareActions(right, left))
}

function isIntercepted(actions: DnrRequestAction[]): boolean {
  const type = actions.at(0)?.type
  return type === 'block' || type === 'collapse' || type === 'redirect' || type === 'upgradeScheme'
}

function isAllow(action: DnrRequestAction): boolean {
  return action.type === 'allow' || action.type === 'allowAllRequests'
}
