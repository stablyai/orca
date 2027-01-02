import type React from 'react'
import { useId, useState } from 'react'
import {
  getAgentCatalog,
  getAgentLabel,
  resolveHostCustomAgentIcon
} from '../../../lib/agent-catalog/agent-catalog'
import { ClaudeIcon, DroidIcon, OpenAIIcon } from '@/components/status-bar/accounts/provider-icons'
import { cn } from '@/lib/class-names'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import { customAcpAgentIcon, type CustomAcpAgentIcon } from '#shared/acp/custom-acp-agent-icon'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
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

function DynamicAgentIconImage({
  src,
  monochrome,
  size,
  className,
  fallbackLetter
}: {
  src: string
  monochrome: boolean
  size: number
  className?: string
  fallbackLetter: string
}): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  const filterId = useId()
  if (failed) {
    return <AgentLetterIcon letter={fallbackLetter} size={size} className={className} />
  }
  if (!monochrome) {
    return (
      <img
        src={src}
        width={size}
        height={size}
        draggable={false}
        alt=""
        aria-hidden
        onError={() => setFailed(true)}
        className={cn('shrink-0 object-contain', className)}
        style={{ borderRadius: 2 }}
      />
    )
  }
  return (
    <span
      aria-hidden
      className={cn('relative inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size }}
    >
      <svg aria-hidden className="pointer-events-none absolute size-0" focusable="false">
        <defs>
          <filter id={filterId} colorInterpolationFilters="sRGB">
            <feFlood floodColor="currentColor" />
            <feComposite in2="SourceAlpha" operator="in" />
          </filter>
        </defs>
      </svg>
      <img
        src={src}
        width={size}
        height={size}
        draggable={false}
        alt=""
        aria-hidden
        onError={() => setFailed(true)}
        className="size-full object-contain"
        style={{ filter: `url(#${filterId})` }}
      />
    </span>
  )
}

export function DynamicAgentIcon({
  agent,
  executionHostId,
  label,
  icon,
  size,
  className
}: {
  agent: string
  executionHostId?: string
  label?: string
  icon?: CustomAcpAgentIcon | null
  size: number
  className?: string
}): React.JSX.Element {
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId, agent)
  const parsedHost =
    executionHostId === undefined ? null : parseRoutableExecutionHostId(executionHostId)
  const desktopConfig = useAppStoreKey('settings', (settings) => {
    if (executionHostId === undefined || parsedHost?.kind === 'local') {
      return (
        settings?.customAcpAgents?.find((entry) => entry.id === agent) ??
        settings?.customCliAgents?.find((entry) => entry.id === agent)
      )
    }
    if (parsedHost?.kind === 'ssh') {
      return settings?.customCliAgents?.find((entry) => entry.id === agent)
    }
    return undefined
  })
  const resolvedIcon =
    icon ??
    (desktopConfig
      ? customAcpAgentIcon(desktopConfig)
      : recomputeOn([revision, agent, executionHostId, statuses], () =>
          resolveHostCustomAgentIcon(agent, executionHostId, statuses)
        ))
  const fallbackLetter = recomputeOn(
    [revision, agent, executionHostId, label, desktopConfig?.name, statuses],
    () => {
      const source =
        label?.trim() ||
        desktopConfig?.name?.trim() ||
        getAgentLabel(agent, executionHostId, statuses).trim()
      return Array.from(source)[0]?.toUpperCase() ?? '?'
    }
  )
  if (resolvedIcon) {
    return (
      <DynamicAgentIconImage
        key={resolvedIcon.url}
        src={resolvedIcon.url}
        monochrome={resolvedIcon.monochrome}
        size={size}
        className={className}
        fallbackLetter={fallbackLetter}
      />
    )
  }
  return <AgentLetterIcon letter={fallbackLetter} size={size} className={className} />
}

export function AgentIcon({
  agent,
  label,
  icon,
  size = 14,
  className,
  monochrome = false,
  executionHostId
}: {
  agent: string | null | undefined
  label?: string
  icon?: CustomAcpAgentIcon | null
  size?: number
  className?: string
  monochrome?: boolean
  executionHostId?: string
}): React.JSX.Element {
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
  const iconAgent = agent === 'dsb' ? 'dsh' : isTuiAgent(agent) ? agent : null
  const bundledFaviconUrl = iconAgent ? AGENT_FAVICON_ASSETS[iconAgent] : undefined
  // Resolve src once so empty iconUrl cannot pass a truthy fallback guard yet render src="".
  const iconSrc = catalogEntry?.iconUrl ?? bundledFaviconUrl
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
  if (catalogEntry?.faviconDomain) {
    // Use Google’s favicon service only when no SVG or bundled favicon exists, as in the README badges.
    return (
      <img
        src={`https://www.google.com/s2/favicons?domain=${catalogEntry.faviconDomain}&sz=64`}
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
    <DynamicAgentIcon
      agent={agent}
      label={label}
      icon={icon}
      size={size}
      className={className}
      executionHostId={executionHostId}
    />
  )
}
