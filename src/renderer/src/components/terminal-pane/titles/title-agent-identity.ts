import { isQoderTerminalTitle } from '../../../../../shared/agent-status/title/providers/qoder-terminal-title'
import { isMCodeTerminalTitle } from '../../../../../shared/agent-status/title/providers/mcode-terminal-title'
import { isLumoTerminalTitle } from '../../../../../shared/agent-status/title/providers/lumo-terminal-title'
import { detectAgentStatusFromTitle } from '../../../../../shared/agent-status/title/agent-title-status'
import {
  isGeminiTerminalTitle,
  isPiTerminalTitle
} from '../../../../../shared/agent-status/title/agent-title-core'
import {
  AGY_AGENT_NAME_RE,
  DROID_AGENT_NAME_RE,
  HERMES_AGENT_NAME_RE,
  titleHasAnyLegacyAgentName
} from '../../../../../shared/agent-status/title/agent-name-token-match'

const EXTRA_TITLE_AGENT_TOKEN_RE =
  /(?<![\w./\\-])(?:cursor-agent|pi)(?:\.(?:exe|cmd|bat|ps1))?(?![\w./\\-])/i

export function titleHasExplicitAgentIdentity(title: string): boolean {
  if (!title) {
    return false
  }
  if (
    title.startsWith('. ') ||
    title.startsWith('* ') ||
    title.startsWith('\u2733') ||
    isQoderTerminalTitle(title) ||
    isMCodeTerminalTitle(title) ||
    isLumoTerminalTitle(title) ||
    isGeminiTerminalTitle(title) ||
    isPiTerminalTitle(title)
  ) {
    return true
  }
  return (
    titleHasAnyLegacyAgentName(title) ||
    AGY_AGENT_NAME_RE.test(title) ||
    DROID_AGENT_NAME_RE.test(title) ||
    HERMES_AGENT_NAME_RE.test(title) ||
    EXTRA_TITLE_AGENT_TOKEN_RE.test(title)
  )
}

export function titleIsInconclusiveNativeDroidTitle(title: string): boolean {
  return /\bDroid\b/i.test(title) && detectAgentStatusFromTitle(title) === null
}
