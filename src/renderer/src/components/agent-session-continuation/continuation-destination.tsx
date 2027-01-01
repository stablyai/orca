import type { ReactNode } from 'react'
import { DynamicAgentIcon } from '@/components/agent/icons/AgentIcon'
import type { AgentPickerChoice } from '@/components/agent/agent-picker-search-rows'
import type {
  AgentPickerDraft,
  AgentPickerEntry
} from '#shared/agent-launch/picker/agent-launch-picker'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import type { NewTabAgentMenuRow } from '#shared/agent-launch/picker/agent-launch-picker-rows'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  chooseInitialContinuationAgent,
  continuationCustomAgents,
  type ContinuationCustomAgent
} from './agent-session-continuation-selection'

type ContinuationDestinationSelection = {
  ready: boolean
  cli: boolean
  choice?: AgentLaunchChoice
}

function customAgentSelection(agent: ContinuationCustomAgent): ContinuationDestinationSelection {
  return {
    ready: true,
    cli: agent.surface === 'terminal',
    choice: {
      agent: agent.agent,
      route: agent.surface === 'terminal' ? 'terminal-tui' : 'structured-native-chat',
      ...(agent.executionHostId ? { executionHostId: agent.executionHostId } : {}),
      ...(agent.surface === 'chat' ? { requestedSurface: 'chat' as const } : {})
    }
  }
}

export function resolveContinuationDestination(args: {
  rows: readonly NewTabAgentMenuRow[]
  pick: {
    request: AgentSessionContinuationRequest | null
    agent: string
    surface?: AgentLaunchSurface
    draft?: AgentPickerDraft
    entry?: AgentPickerEntry
  } | null
  request: AgentSessionContinuationRequest | null
  pickable: readonly TuiAgent[]
  detectedIds: readonly TuiAgent[] | null | undefined
  defaultAgent: unknown
  selectionFor: (
    agent: string | null,
    surface?: AgentLaunchSurface
  ) => ContinuationDestinationSelection
  onPick: (agent: string) => void
}): {
  agent: string | null
  selection: ContinuationDestinationSelection
  draft?: AgentPickerDraft
  entry?: AgentPickerEntry
  choices: AgentPickerChoice[]
  customAgentIds: ReadonlySet<string>
  triggerLabel?: string
  triggerIcon?: ReactNode
} {
  const customAgents = continuationCustomAgents(args.rows)
  const validPick =
    args.pick &&
    args.pick.request === args.request &&
    (args.pickable.some((agent) => agent === args.pick?.agent) ||
      customAgents.some((agent) => agent.agent === args.pick?.agent))
      ? args.pick
      : null
  const selectedCustomAgent = validPick
    ? customAgents.find((agent) => agent.agent === validPick.agent)
    : undefined
  const fallbackAgent = chooseInitialContinuationAgent({
    availableAgents: [...args.pickable],
    automaticAgents: args.pickable.filter((agent) => args.detectedIds?.includes(agent)),
    sourceAgent: args.request?.avoidSourceAgent ? null : (args.request?.source.sourceAgent ?? null),
    defaultAgent: args.defaultAgent
  })
  const choices: AgentPickerChoice[] = customAgents.map((custom) => {
    const iconAt = (size: number) => (
      <DynamicAgentIcon
        agent={custom.agent}
        executionHostId={custom.executionHostId}
        icon={custom.icon}
        label={custom.label}
        size={size}
      />
    )
    return {
      id: `custom:${custom.agent}`,
      label: custom.label,
      leading: true,
      checked: selectedCustomAgent?.agent === custom.agent,
      icon: iconAt(14),
      iconAt,
      matches: (query: string) => {
        const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
        const haystack = `${custom.label} ${custom.agent}`.toLowerCase()
        return words.every((word) => haystack.includes(word))
      },
      onSelect: () => args.onPick(custom.agent)
    }
  })
  const triggerIcon = selectedCustomAgent ? (
    <DynamicAgentIcon
      agent={selectedCustomAgent.agent}
      executionHostId={selectedCustomAgent.executionHostId}
      icon={selectedCustomAgent.icon}
      label={selectedCustomAgent.label}
      size={14}
    />
  ) : undefined
  return {
    agent: validPick?.agent ?? fallbackAgent,
    selection: selectedCustomAgent
      ? customAgentSelection(selectedCustomAgent)
      : args.selectionFor(validPick?.agent ?? fallbackAgent, validPick?.surface),
    draft: validPick?.draft,
    entry: validPick?.entry,
    choices,
    customAgentIds: new Set(customAgents.map((agent) => agent.agent)),
    triggerLabel: selectedCustomAgent?.label,
    triggerIcon
  }
}
