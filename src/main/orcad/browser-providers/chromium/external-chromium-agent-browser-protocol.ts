import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { BrowserError } from '../../../browser/browser-error'
import { isAgentBrowserStaleRefError } from '../../../browser/agent-browser/protocol/agent-browser-batch-command'

export const AgentBrowserCreatedTab = lazyZodSchema(() =>
  z.object({ tabId: z.string().min(1), targetId: z.string().min(1).optional() })
)

const AgentBrowserTab = lazyZodSchema(() =>
  z.object({
    active: z.boolean(),
    tabId: z.string(),
    targetId: z.string().optional(),
    label: z.string().nullish(),
    title: z.string(),
    url: z.string()
  })
)
const AgentBrowserTabsResult = lazyZodSchema(() =>
  z.object({ tabs: z.array(AgentBrowserTab).optional() })
)
const AgentBrowserStep = lazyZodSchema(() =>
  z.object({
    success: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().nullable().optional()
  })
)
export const AgentBrowserBatch = lazyZodSchema(() =>
  z.object({
    success: z.boolean().optional(),
    data: z.array(AgentBrowserStep).optional(),
    error: z.string().nullable().optional()
  })
)
export const AgentBrowserEnvelope = lazyZodSchema(() =>
  z.object({
    success: z.boolean(),
    data: z.unknown().optional(),
    error: z.string().nullable().optional()
  })
)

export type AgentBrowserTab = z.infer<typeof AgentBrowserTab>
export type AgentBrowserStep = z.infer<typeof AgentBrowserStep>

function classifyAgentBrowserError(message: string): string {
  if (isAgentBrowserStaleRefError(message)) {
    return 'browser_stale_ref'
  }
  if (/evaluation error/i.test(message)) {
    return 'browser_eval_error'
  }
  if (/navigation|net::err/i.test(message)) {
    return 'browser_navigation_failed'
  }
  if (/timed out|timeout/i.test(message)) {
    return 'browser_timeout'
  }
  if (/tab.*not found|unknown tab/i.test(message)) {
    return 'browser_tab_not_found'
  }
  return 'browser_error'
}

export function parseAgentBrowserTabs(raw: unknown): AgentBrowserTab[] {
  return AgentBrowserTabsResult.parse(raw).tabs ?? []
}

export function normalizeAttachedChromiumTabKeys(
  command: readonly string[],
  result: unknown
): unknown {
  if (command[0] !== 'tab' || (command.length > 1 && command[1] !== 'list')) {
    return result
  }
  // The registry uses tabId as an opaque driver reference. For attachment that reference must
  // survive daemon replacement, so pass CDP target IDs through both single and batch tab reads.
  return {
    tabs: parseAgentBrowserTabs(result).flatMap((tab) =>
      tab.targetId ? [{ ...tab, tabId: tab.targetId }] : []
    )
  }
}

export function agentBrowserError(error: string | null | undefined): BrowserError {
  const message = error?.trim() || 'Unknown browser error.'
  return new BrowserError(classifyAgentBrowserError(message), message)
}

export function agentBrowserEvalCommand(script: string): string[] {
  // eval reads a leading -b or --stdin as its own option; base64 never starts with "-".
  return ['eval', '-b', Buffer.from(script).toString('base64')]
}
