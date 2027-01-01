import { isValidCustomAcpAgentId } from '../acp/custom-acp-agents'
import type { AgentStatusHarness } from '../agent-status/contracts/agent-status-types'
import type { AgentHookSource } from './transport/agent-hook-relay'

export const HOOK_SOURCE_BY_PATHNAME: Readonly<Record<string, AgentHookSource>> = Object.freeze({
  '/hook/claude': 'claude',
  '/hook/codex': 'codex',
  '/hook/qoder': 'qoder',
  '/hook/qoder-cn': 'qoder-cn',
  '/hook/qwen-code': 'qwen-code',
  '/hook/codebuddy': 'codebuddy',
  '/hook/gemini': 'gemini',
  '/hook/antigravity': 'antigravity',
  '/hook/amp': 'amp',
  '/hook/opencode': 'opencode',
  '/hook/opencode2': 'opencode2',
  '/hook/mimo-code': 'mimo-code',
  '/hook/cursor': 'cursor',
  '/hook/pi': 'pi',
  '/hook/omp': 'omp',
  '/hook/prime-agent': 'prime-agent',
  '/hook/droid': 'droid',
  '/hook/command-code': 'command-code',
  '/hook/grok': 'grok',
  '/hook/copilot': 'copilot',
  '/hook/hermes': 'hermes',
  '/hook/devin': 'devin',
  '/hook/kimi': 'kimi',
  '/hook/mistral-vibe': 'mistral-vibe',
  '/hook/muse': 'muse',
  '/hook/zcode': 'zcode',
  '/hook/dsh': 'dsh',
  '/hook/jcode': 'jcode',
  '/hook/kiro': 'kiro'
})

export function resolveHookSource(pathname: string): AgentHookSource | null {
  return HOOK_SOURCE_BY_PATHNAME[pathname] ?? null
}
/** Extract the pathname for ordinary origin-form hook URLs without allocating a URL instance. */
export function hookPathname(url: string | undefined): string {
  if (!url || url === '/') {
    return '/'
  }
  if (
    url.charCodeAt(0) === 47 &&
    url.charCodeAt(1) !== 47 &&
    !url.includes('#') &&
    !url.includes('\\') &&
    !url.includes('/.') &&
    !url.includes('%') &&
    url.trim() === url
  ) {
    const queryIndex = url.indexOf('?')
    return queryIndex === -1 ? url : url.slice(0, queryIndex)
  }
  return new URL(url, 'http://127.0.0.1').pathname
}

export type CustomHookRoute = {
  source: Extract<AgentHookSource, 'claude' | 'pi'>
  agentId: string
  harness?: AgentStatusHarness
  /** True for `/hook/custom/status/<agentId>` generic status webhooks. */
  translateStatusPayload?: true
}

const CUSTOM_HOOK_PATH_RE = /^\/hook\/custom\/(claude|pi|status)\/([^/]+)$/

/** Routes `/hook/custom/<preset>/<agentId>` for user-configured CLI agents using built-in hook dialects. */
export function resolveCustomHookRoute(pathname: string): CustomHookRoute | null {
  const match = CUSTOM_HOOK_PATH_RE.exec(pathname)
  if (!match) {
    return null
  }
  const preset = match[1]
  const agentId = match[2]
  if (!agentId || !isValidCustomAcpAgentId(agentId)) {
    return null
  }
  if (preset === 'status') {
    return { source: 'claude', agentId, translateStatusPayload: true }
  }
  if (preset === 'claude') {
    return { source: 'claude', agentId, harness: 'claude' }
  }
  return { source: 'pi', agentId }
}
