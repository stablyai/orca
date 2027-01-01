import type { AgentPickerSurface } from './agent-launch-picker'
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
type ChatProgramObservation = AgentSessionChatProgram | 'unlearned'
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

export type CustomChatAgentRowInput = {
  agent: string
  displayName?: string
}

type AgentRowIcon = { url: string; monochrome: boolean }

export type CustomCliAgentRowInput = {
  agent: string
  displayName?: string
  icon?: AgentRowIcon | null
}

export type NewTabAgentMenuRow =
  /** `setup`: the agent isn't installed there, so its chat opens with an offer to install it. */
  (
    | { kind: 'chat'; agent: string; setup?: true; custom?: true; displayName?: string }
    | {
        kind: 'chat-unavailable'
        agent: string
        reason: ChatUnavailableReason
        custom?: true
        displayName?: string
      }
    | { kind: 'cli'; agent: TuiAgent; chat?: true }
    | { kind: 'terminal'; agent: string; custom?: true; displayName?: string }
  ) & {
    executionHostId?: ExecutionHostId
    /** From the host's own settings, which this computer may not have. */
    icon?: AgentRowIcon
  }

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

/** An implicit launch waits for the host default; a user's surface choice is already known. */
export function agentPickerDefaultSurfaceReady(
  entry: { defaultSurfacePending?: boolean },
  explicitSurface?: AgentPickerSurface
): boolean {
  return !entry.defaultSurfacePending || explicitSurface !== undefined
}

export function agentPickerLaunchDraftReady(
  entry: { defaultSurfacePending?: boolean },
  draft: { surface: AgentPickerSurface; surfaceImplicit?: boolean }
): boolean {
  return agentPickerDefaultSurfaceReady(entry, draft.surfaceImplicit ? undefined : draft.surface)
}

export type NewTabAgentMenuSettings = NativeChatDefaultSettings &
  Partial<Pick<GlobalSettings, 'defaultTuiAgent' | 'disabledTuiAgents'>>

export function buildNewTabAgentMenuRows(args: {
  settings: NewTabAgentMenuSettings | null | undefined
  detectedOnHost: readonly TuiAgent[] | null
  chatAgents: readonly TuiAgent[]
  customChatAgents?: readonly CustomChatAgentRowInput[]
  customCliAgents?: readonly CustomCliAgentRowInput[]
  hostChatAnswer: (agent: string) => HostChatAnswer
  /** Whether the chat's own program runs there, which for some agents is not their CLI. */
  chatProgram: (agent: string) => ChatProgramObservation
  /** Offer chats for agents the host lacks: the chat walks through installing and signing in. */
  offerAgentSetup?: boolean
  /** Even when the default surface is terminal, include installed chat-only agents (no CLI) and say
   *  which CLIs are too old to chat. */
  includeChatOnlyInstalled?: boolean
  hostPlatform?: string | null
}): NewTabAgentMenuRow[] {
  const { settings } = args
  const defaultAgent = settings?.defaultTuiAgent
  const installed = filterEnabledTuiAgents(args.detectedOnHost ?? [], settings?.disabledTuiAgents)
  const customTerminals: NewTabAgentMenuRow[] = (args.customCliAgents ?? []).map((custom) => ({
    kind: 'terminal',
    agent: custom.agent,
    custom: true,
    ...(custom.displayName ? { displayName: custom.displayName } : {}),
    ...(custom.icon ? { icon: custom.icon } : {})
  }))
  if (args.hostChatAnswer('claude') === 'no-chats') {
    return [
      ...orderAgentLaunchPickerAgents(defaultAgent, installed).map((agent) => ({
        kind: 'terminal' as const,
        agent
      })),
      ...customTerminals
    ]
  }
  const runnable: TuiAgent[] = []
  const unavailable = new Map<TuiAgent, ChatUnavailableReason>()
  const chatAgents = filterEnabledTuiAgents(args.chatAgents, settings?.disabledTuiAgents)
  const canOpen = (agent: TuiAgent): boolean =>
    chatProgramOffered(args.chatProgram(agent)) ||
    (args.chatProgram(agent) === 'unknown' && installed.includes(agent))
  // Only uninstalled programs: an unreadable one stays a failed check, never an install prompt.
  const needsSetup = (agent: TuiAgent): boolean =>
    args.offerAgentSetup === true &&
    agentSessionInstallCommand(agent, args.hostPlatform) !== null &&
    args.detectedOnHost !== null &&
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
          : args.detectedOnHost === null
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
    ...(!args.detectedOnHost?.includes(agent) && !chatProgramInstalled(args.chatProgram(agent))
      ? { setup: true as const }
      : {})
  }))
  const customChats: NewTabAgentMenuRow[] = []
  const customUnavailable: NewTabAgentMenuRow[] = []
  for (const custom of args.customChatAgents ?? []) {
    const answer = args.hostChatAnswer(custom.agent)
    const program = args.chatProgram(custom.agent)
    if (answer === 'yes' && (chatProgramOffered(program) || program === 'unknown')) {
      customChats.push({
        kind: 'chat',
        agent: custom.agent,
        custom: true,
        ...(custom.displayName ? { displayName: custom.displayName } : {})
      })
    } else {
      const reason: ChatUnavailableReason =
        answer === 'yes'
          ? program === 'missing'
            ? 'not-installed'
            : 'check-failed'
          : answer === 'not-yet-known'
            ? 'check-failed'
            : answer === 'no-chats'
              ? 'not-on-host'
              : answer
      customUnavailable.push({
        kind: 'chat-unavailable',
        agent: custom.agent,
        custom: true,
        ...(custom.displayName ? { displayName: custom.displayName } : {}),
        reason
      })
    }
  }
  return [
    // Chats the host runs now lead the ones that install their agent first.
    ...chats.filter(agentMenuRowReady),
    ...customChats,
    ...chats.filter((row) => !agentMenuRowReady(row)),
    ...orderAgentLaunchPickerAgents(defaultAgent, [...unavailable.keys()]).map((agent) => ({
      kind: 'chat-unavailable' as const,
      agent,
      reason: unavailable.get(agent) ?? 'not-on-host'
    })),
    ...customUnavailable,
    ...orderAgentLaunchPickerAgents(
      defaultAgent,
      installed.filter((agent) => !runnable.includes(agent))
    ).map((agent) => ({
      kind: 'cli' as const,
      agent,
      ...(chatToo.has(agent) ? { chat: true as const } : {})
    })),
    ...customTerminals
  ]
}
