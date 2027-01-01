import {
  isClaudeManagementTitle,
  isCursorAgentTitle
} from '#shared/agent-status/title/agent-title-core'
import { containsAgentSpinnerGlyph } from '#shared/agent-status/title/agent-title-glyphs'
import { getAgentLabel } from '#shared/agent-status/title/agent-title-identity'
import { detectAgentStatusFromTitle } from '#shared/agent-status/title/agent-title-status'
import { isSyntheticAgentPermissionTitle } from '#shared/agent-status/title/synthetic-agent-title'
import {
  resolveExplicitTerminalTitleAgentType
} from '#shared/agent-status/title/terminal-title-agent-type'
import {
  isJcodeIdentityTerminalTitle,
  jcodePaneTitleStatus
} from '#shared/agent-status/title/providers/jcode-terminal-title'

/** True when a title change alters agent activity classification (smart sort & attention inputs). */
export function isTitleClassificationChanged(previous: string, next: string): boolean {
  return (
    detectAgentStatusFromTitle(previous) !== detectAgentStatusFromTitle(next) ||
    isSyntheticAgentPermissionTitle(previous) !== isSyntheticAgentPermissionTitle(next)
  )
}

/** Captures every title-derived agent status/identity signal so display-only ticks stay keyed. */
export function titleSemanticSignature(title: string): string {
  const status = detectAgentStatusFromTitle(title) ?? ''
  const permission = isSyntheticAgentPermissionTitle(title) ? '1' : '0'
  const label = getAgentLabel(title) ?? ''
  const explicitAgent = resolveExplicitTerminalTitleAgentType(title) ?? ''
  const spinner = containsAgentSpinnerGlyph(title) ? '1' : '0'
  const mgmt = isClaudeManagementTitle(title) ? '1' : '0'
  const cursor = isCursorAgentTitle(title) ? '1' : '0'
  const jcodeId = isJcodeIdentityTerminalTitle(title) ? '1' : '0'
  const jcodeStatus = jcodePaneTitleStatus(title, 'jcode') ?? ''
  return [
    status,
    permission,
    label,
    explicitAgent,
    spinner,
    mgmt,
    cursor,
    jcodeId,
    jcodeStatus
  ].join('|')
}
