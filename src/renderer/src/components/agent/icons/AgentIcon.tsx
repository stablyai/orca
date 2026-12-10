import {
  allowPassiveRemoteMedia,
  isRemoteMediaUrl
} from '../../../../../shared/privacy/privacy-policy'
import { useAppStore } from '@/store/index'
import { faviconUrlFromWebsite } from '../../../../../shared/repository/appearance/repo-icon'
import type React from 'react'
import { cn } from '@/lib/class-names'
import { getAgentCatalog, getAgentLabel } from '../../../lib/agent-catalog/agent-catalog'
import { ClaudeIcon, DroidIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import {
  AgentLetterIcon,
  AiderIcon,
  CopilotIcon,
  GrokIcon,
  KiloIcon,
  OmpIcon,
  OpenCodeIcon,
  PiIcon
} from './agent-icon-glyphs'
import { AGENT_FAVICON_ASSETS } from './agent-favicon-assets'

export function AgentIcon({
  agent,
  size = 14,
  className,
  monochrome = false
}: {
  agent: TerminalAgent | null | undefined
  size?: number
  className?: string
  monochrome?: boolean
}): React.JSX.Element {
  const privacyModeEnabled = useAppStore((s) => s.settings?.privacyModeEnabled)
  const settings = { privacyModeEnabled }
  const remoteMediaAllowed = allowPassiveRemoteMedia(settings)
  const mutedClass = monochrome ? cn('grayscale opacity-75', className) : className
  // Unknown identity gets a neutral glyph so Codex panes cannot briefly display Claude’s icon before hooks arrive.
  if (!agent) {
    return <AgentLetterIcon letter="?" size={size} className={className} />
  }
  if (agent === 'claude' || agent === 'claude-agent-teams') {
    return <ClaudeIcon size={size} className={className} monochrome={monochrome} />
  }
  if (agent === 'codex') {
    return <OpenAIIcon size={size} className={className} />
  }
  if (agent === 'droid') {
    return <DroidIcon size={size} className={mutedClass} />
  }
  if (agent === 'pi') {
    return <PiIcon size={size} className={className} />
  }
  if (agent === 'omp') {
    return <OmpIcon size={size} className={className} monochrome={monochrome} />
  }
  if (agent === 'aider') {
    return <AiderIcon size={size} className={className} />
  }
  if (agent === 'kilo') {
    return <KiloIcon size={size} className={mutedClass} />
  }
  if (agent === 'copilot') {
    return <CopilotIcon size={size} className={className} />
  }
  if (agent === 'grok') {
    return <GrokIcon size={size} className={className} />
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    return <OpenCodeIcon size={size} className={className} />
  }
  const catalogEntry = getAgentCatalog().find((a) => a.id === agent)
  // Prefer bundled favicons for offline use and regions where Google’s service is unreachable (#8451).
  const iconAgent = agent === 'dsb' ? 'dsh' : agent
  const bundledFaviconUrl = AGENT_FAVICON_ASSETS[iconAgent]
  // Resolve src once so empty iconUrl cannot pass a truthy fallback guard yet render src="".
  const customIcon = catalogEntry?.iconUrl
  const iconSrc =
    (remoteMediaAllowed || !isRemoteMediaUrl(customIcon) ? customIcon : null) ?? bundledFaviconUrl
  if (iconSrc) {
    return (
      <img
        src={iconSrc}
        width={size}
        height={size}
        className={mutedClass}
        alt=""
        aria-hidden
        style={{ borderRadius: 2 }}
      />
    )
  }
  const favicon = catalogEntry?.faviconDomain
    ? faviconUrlFromWebsite(catalogEntry.faviconDomain, settings)
    : null
  if (favicon) {
    // Use Google’s favicon service only when no SVG or bundled favicon exists, as in the README badges.
    return (
      <img
        src={favicon}
        width={size}
        height={size}
        className={mutedClass}
        alt=""
        aria-hidden
        style={{ borderRadius: 2 }}
      />
    )
  }
  return (
    <AgentLetterIcon
      letter={getAgentLabel(agent).charAt(0).toUpperCase()}
      size={size}
      className={className}
    />
  )
}
