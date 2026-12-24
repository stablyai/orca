import {
  CLAUDE_STATUSLINE_PATHNAME,
  readClaudeStatusLineForm,
  readClaudeStatusLineRateLimits,
  type ClaudeStatusLineRateLimits
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { readClaudeStatusLineModel } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-statusline-model'
import { maybeHandleAntigravityStatusLine } from '../../antigravity/statusline/antigravity-statusline-feed'

export function maybeHandleStatusLineHook(
  pathname: string,
  body: unknown,
  onClaudeRateLimits: ((event: ClaudeStatusLineRateLimits) => void) | null,
  onClaudeModel: (model: NonNullable<ReturnType<typeof readClaudeStatusLineModel>>) => void,
  acceptsClaudeRoute: () => boolean
): boolean {
  if (pathname === CLAUDE_STATUSLINE_PATHNAME) {
    const form = acceptsClaudeRoute() ? readClaudeStatusLineForm(body) : null
    if (form) {
      const rateLimits = readClaudeStatusLineRateLimits(form)
      if (rateLimits) {
        onClaudeRateLimits?.(rateLimits)
      }
      const modelReport = readClaudeStatusLineModel(form)
      if (modelReport) {
        onClaudeModel(modelReport)
      }
    }
    return true
  }
  return maybeHandleAntigravityStatusLine(pathname, body)
}
