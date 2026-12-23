import type { AgentPickerEntry, AgentPickerSurface } from './agent-launch-picker'
import type { GlobalSettings } from '../../settings/global-settings-types'
import {
  nativeChatPreferenceFor,
  type NativeChatDefaultSettings
} from '../choices/structured-native-chat-launch-route'
import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { TuiAgent } from '../catalog/tui-agent'
import { filterEnabledTuiAgents, TUI_AGENT_AUTO_PICK_ORDER } from '../catalog/tui-agent-selection'
import type { AgentSessionChatProgram } from '../../agent-session/agent-discovery/agent-session-agent-availability'
import { agentSessionInstallCommand } from '../../agent-session/lifecycle/launch/agent-session-setup-commands'
import {
  hiddenDuplicateOpenCodeId,
  type OpenCodeDuplicateInstall
} from './opencode-duplicate-picker'

export type HostChatAnswer =
  | 'yes'
  | 'not-yet-known'
  | 'ssh'
  | 'wsl'
  | 'subfolder'
  | 'not-on-host'
  /** The host is Windows, where this agent has no chat. */
  | 'windows'
  /** The installed CLI on the host is older than chat requires. */
  | 'too-old'
  | 'no-chats'
export type ChatProgramObservation = AgentSessionChatProgram | 'unlearned'
const chatProgramOffered = (program: ChatProgramObservation) =>
  program === 'available' || program === 'installable'

/** An agent whose CLI isn't detected still counts as installed when its chat program is there. */
export const chatProgramInstalled = (program: ChatProgramObservation): boolean =>
  program === 'available'

export function orderAgentLaunchPickerAgents(
  defaultAgent: TuiAgent | 'blank' | null | undefined,
  detected: readonly TuiAgent[],
  disabled?: Iterable<unknown> | null
): TuiAgent[] {
  const enabled = filterEnabledTuiAgents(detected, disabled)
  const ordered = TUI_AGENT_AUTO_PICK_ORDER.filter((agent) => enabled.includes(agent))
  return defaultAgent && defaultAgent !== 'blank' && ordered.includes(defaultAgent)
    ? [defaultAgent, ...ordered.filter((agent) => agent !== defaultAgent)]
    : ordered
}

export type ChatUnavailableReason =
  | 'check-failed'
  | 'not-installed'
  | 'ssh'
  | 'wsl'
  | 'subfolder'
  | 'not-on-host'
  | 'windows'
  | 'too-old'

export type NewTabAgentMenuRow =
  /** `setup`: the agent isn't installed there, so its chat opens with an offer to install it. */
  (
    | { kind: 'chat'; agent: TuiAgent; setup?: true }
    | { kind: 'chat-unavailable'; agent: TuiAgent; reason: ChatUnavailableReason }
    | { kind: 'cli'; agent: TuiAgent; chat?: true }
    | { kind: 'terminal'; agent: TuiAgent }
  ) & { executionHostId?: ExecutionHostId }

export function agentMenuRowSupportsChat(row: NewTabAgentMenuRow): boolean {
  return row.kind === 'chat' || (row.kind === 'cli' && row.chat === true)
}

/** Launches the agent as it is on the host now: not a chat that installs it first, not an unavailable one. */
export function agentMenuRowReady(row: NewTabAgentMenuRow): boolean {
  return row.kind === 'cli' || row.kind === 'terminal' || (row.kind === 'chat' && !row.setup)
}

/** The agent is installed, but its CLI must be updated before it can chat. */
export function agentMenuRowTooOld(row: NewTabAgentMenuRow): boolean {
  return row.kind === 'chat-unavailable' && row.reason === 'too-old'
}

/** The same readiness for a whole-agent row showing `surface`: its chat must not be one that installs the agent first. */
export function agentPickerSurfaceReady(
  entry: { rows: readonly NewTabAgentMenuRow[] },
  surface: AgentPickerSurface
): boolean {
  return surface !== 'chat' || !entry.rows.some((row) => row.kind === 'chat' && row.setup)
}

export type NewTabAgentMenuSettings = NativeChatDefaultSettings &
  Partial<Pick<GlobalSettings, 'defaultTuiAgent' | 'disabledTuiAgents'>>

export function buildNewTabAgentMenuRows(args: {
  settings: NewTabAgentMenuSettings | null | undefined
  detectedOnHost: readonly TuiAgent[] | null
  chatAgents: readonly TuiAgent[]
  hostChatAnswer: (agent: TuiAgent) => HostChatAnswer
  /** Whether the chat's own program runs there, which for some agents is not their CLI. */
  chatProgram: (agent: TuiAgent) => ChatProgramObservation
  /** Offer chats for agents the host lacks: the chat walks through installing and signing in. */
  offerAgentSetup?: boolean
  /** Even when the default surface is terminal, include installed chat-only agents (no CLI) and say
   *  which CLIs are too old to chat. */
  includeChatOnlyInstalled?: boolean
  hostPlatform?: string | null
  openCodeDuplicate?: OpenCodeDuplicateInstall | null
  openCodePreferred?: TuiAgent | 'blank' | null
}): NewTabAgentMenuRow[] {
  const { settings } = args
  const defaultAgent = settings?.defaultTuiAgent
  const rawInstalled = filterEnabledTuiAgents(
    args.detectedOnHost ?? [],
    settings?.disabledTuiAgents
  )
  const rawChatAgents = filterEnabledTuiAgents(args.chatAgents, settings?.disabledTuiAgents)
  const preferredOpenCode =
    args.openCodePreferred === 'opencode' || args.openCodePreferred === 'opencode2'
      ? args.openCodePreferred
      : defaultAgent
  const presentOpenCode = [
    ...new Set([
      ...rawInstalled,
      ...rawChatAgents.filter((agent) => chatProgramInstalled(args.chatProgram(agent)))
    ])
  ]
  const hiddenOpenCode = hiddenDuplicateOpenCodeId(
    presentOpenCode,
    args.openCodeDuplicate,
    preferredOpenCode
  )
  const detectedOnHost =
    args.detectedOnHost === null
      ? null
      : hiddenOpenCode
        ? args.detectedOnHost.filter((agent) => agent !== hiddenOpenCode)
        : args.detectedOnHost
  const installed = hiddenOpenCode
    ? rawInstalled.filter((agent) => agent !== hiddenOpenCode)
    : rawInstalled
  if (args.hostChatAnswer('claude') === 'no-chats') {
    return orderAgentLaunchPickerAgents(defaultAgent, installed).map((agent) => ({
      kind: 'terminal',
      agent
    }))
  }
  const runnable: TuiAgent[] = []
  const unavailable = new Map<TuiAgent, ChatUnavailableReason>()
  const chatAgents = hiddenOpenCode
    ? rawChatAgents.filter((agent) => agent !== hiddenOpenCode)
    : rawChatAgents
  const canOpen = (agent: TuiAgent): boolean =>
    chatProgramOffered(args.chatProgram(agent)) ||
    (args.chatProgram(agent) === 'unknown' && installed.includes(agent))
  // Only uninstalled programs: an unreadable one stays a failed check, never an install prompt.
  const needsSetup = (agent: TuiAgent): boolean =>
    args.offerAgentSetup === true &&
    agentSessionInstallCommand(agent, args.hostPlatform) !== null &&
    detectedOnHost !== null &&
    !installed.includes(agent) &&
    ['missing', 'installable'].includes(args.chatProgram(agent))
  const chatToo = new Set<TuiAgent>()
  for (const agent of chatAgents) {
    // A refused chat-only install is not this host's agent, so the install-first fallback stays.
    const chatOnly =
      args.includeChatOnlyInstalled === true &&
      !installed.includes(agent) &&
      chatProgramInstalled(args.chatProgram(agent)) &&
      args.hostChatAnswer(agent) === 'yes'
    const displayed = chatOnly || nativeChatPreferenceFor(settings, agent)
    if (!displayed && (!installed.includes(agent) || !canOpen(agent))) {
      continue
    }
    const answer = args.hostChatAnswer(agent)
    if (!displayed) {
      if (answer === 'yes') {
        chatToo.add(agent)
      } else if (answer === 'too-old' && args.includeChatOnlyInstalled) {
        unavailable.set(agent, 'too-old')
      }
      continue
    }
    const program = args.chatProgram(agent)
    if (answer === 'yes' && (canOpen(agent) || needsSetup(agent))) {
      runnable.push(agent)
    } else {
      unavailable.set(
        agent,
        answer === 'yes'
          ? program === 'missing'
            ? 'not-installed'
            : 'check-failed'
          : detectedOnHost === null
            ? 'check-failed'
            : answer === 'not-yet-known'
              ? 'check-failed'
              : answer === 'no-chats'
                ? 'not-on-host'
                : answer
      )
    }
  }
  // A host with no agents at all offers chats that set one up, so a first agent is findable.
  if (runnable.length === 0 && unavailable.size === 0 && installed.length === 0) {
    runnable.push(
      ...chatAgents.filter((agent) => needsSetup(agent) && args.hostChatAnswer(agent) === 'yes')
    )
  }
  const chats = orderAgentLaunchPickerAgents(defaultAgent, runnable).map((agent) => ({
    kind: 'chat' as const,
    agent,
    ...(!detectedOnHost?.includes(agent) && !chatProgramInstalled(args.chatProgram(agent))
      ? { setup: true as const }
      : {})
  }))
  return [
    // Chats the host runs now lead the ones that install their agent first.
    ...chats.filter(agentMenuRowReady),
    ...chats.filter((row) => !agentMenuRowReady(row)),
    ...orderAgentLaunchPickerAgents(defaultAgent, [...unavailable.keys()]).map((agent) => ({
      kind: 'chat-unavailable' as const,
      agent,
      reason: unavailable.get(agent) ?? 'not-on-host'
    })),
    ...orderAgentLaunchPickerAgents(
      defaultAgent,
      installed.filter((agent) => !runnable.includes(agent))
    ).map((agent) => ({
      kind: 'cli' as const,
      agent,
      ...(chatToo.has(agent) ? { chat: true as const } : {})
    }))
  ]
}

export function agentPickerHydrationQueue(
  entries: readonly AgentPickerEntry[],
  selected: () => TuiAgent | undefined
): () => number | undefined {
  const pending = new Set(entries.flatMap((entry, index) => (entry.surfaces.length ? [index] : [])))
  return () => {
    const preferred = entries.findIndex((entry) => entry.agent === selected())
    const index = pending.has(preferred) ? preferred : pending.values().next().value
    if (index !== undefined) {
      pending.delete(index)
    }
    return index
  }
}
