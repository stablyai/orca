import { useState } from 'react'
import {
  BOT_AGENTS,
  isBotNativeChatAgent,
  type BotAgent,
  type BotHomeMode
} from '../../../../shared/bot-types'
import {
  botAgentPermissionModes,
  type BotAgentChatDefault,
  type BotAgentSetup
} from './BotAgentLaunchPicker'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AgentChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { newBotAgent } from '../../../../shared/bots/bot-agent-choices'
import type { BotAgentMenu } from './use-bot-agent-choices'

/** The owner's permission for the bot, whichever agent it ends up on: a mode, or the chats' own. */
export type BotPermissionIntent = AgentChatPermissionMode | 'inherit'

function offersPermissions(agent: BotAgent, homeMode?: BotHomeMode): boolean {
  return botAgentPermissionModes(agent, homeMode).length > 0
}

/** The mode a bot with `intent` runs in on `agent`, as its chats resolve a saved override: the mode
 *  itself where the agent offers it, else Ask. None for the chats' own or an agent without modes. */
function effectiveMode(
  agent: BotAgent,
  homeMode: BotHomeMode | undefined,
  intent: BotPermissionIntent
): AgentChatPermissionMode | undefined {
  const modes = botAgentPermissionModes(agent, homeMode)
  if (!modes.length || intent === 'inherit') {
    return undefined
  }
  return modes.find((mode) => mode === intent) ?? (modes.includes('ask') ? 'ask' : undefined)
}

/** `setup` showing what `intent` runs as on its agent, so the picker never shows the chats' own for a
 *  kept mode the agent lacks. */
function withIntent(setup: BotAgentSetup, intent: BotPermissionIntent): BotAgentSetup {
  const { permissionMode: _shown, ...rest } = setup
  const mode = effectiveMode(setup.agent, setup.homeMode, intent)
  return mode ? { ...rest, permissionMode: mode } : rest
}

/** Updates `intent` across agent, surface, and model edits; clearing the shown mode on the same
 *  setup restores inherited chat defaults. */
function nextIntent(
  intent: BotPermissionIntent,
  current: BotAgentSetup,
  next: BotAgentSetup,
  permissionPicked: boolean
): BotPermissionIntent {
  if (permissionPicked) {
    return next.permissionMode ?? 'inherit'
  }
  if (!offersPermissions(next.agent, next.homeMode)) {
    return intent
  }
  if (next.agent !== current.agent || next.homeMode !== current.homeMode) {
    return next.permissionMode &&
      next.permissionMode !== effectiveMode(next.agent, next.homeMode, intent)
      ? next.permissionMode
      : intent
  }
  if (!next.permissionMode) {
    return 'inherit'
  }
  return next.permissionMode === current.permissionMode ? intent : next.permissionMode
}

function sameSetup(left: BotAgentSetup, right: BotAgentSetup): boolean {
  return (
    left.agent === right.agent &&
    (left.homeMode ?? 'ui') === (right.homeMode ?? 'ui') &&
    JSON.stringify(left.launch ?? null) === JSON.stringify(right.launch ?? null) &&
    (left.permissionMode ?? null) === (right.permissionMode ?? null)
  )
}

type BotAgentSetupMenuInput = Pick<BotAgentMenu, 'choices' | 'defaultAgent'> &
  Partial<
    Pick<
      BotAgentMenu,
      | 'defaultSetup'
      | 'defaultHomeMode'
      | 'defaultLaunch'
      | 'defaultPermissionMode'
      | 'choicesForMode'
      | 'defaultsForAgent'
    >
  >

function buildAgentSetup(
  agent: BotAgent,
  hasExplicitMode: boolean,
  mode: BotHomeMode,
  launch?: BotAgentSetup['launch'],
  permissionMode?: BotAgentSetup['permissionMode']
): BotAgentSetup {
  const effectiveHomeMode = !isBotNativeChatAgent(agent) ? 'cli' : mode
  return {
    agent,
    ...(hasExplicitMode || effectiveHomeMode === 'cli' ? { homeMode: effectiveHomeMode } : {}),
    ...(launch ? { launch } : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
}

/** Tracks a new bot's setup on `hostId`, resetting host-specific picks when switching computers.
 *  `keptPermission` (shared links) stays pinned across agents until the owner picks another. */
export function useBotAgentSetup(
  menu: BotAgentSetupMenuInput,
  hostId: ExecutionHostId,
  initialAgent?: BotAgent,
  keptPermission?: AgentChatPermissionMode,
  /** The agents this computer runs as it is now: an `initialAgent` it would only install first
   *  isn't picked at first (the owner can still pick it). */
  runnable?: readonly BotAgent[]
) {
  const { choices, defaultAgent } = menu
  // `chat-default`: the owner chose Chat default, so it follows each computer's default agent.
  const [picked, setPicked] = useState<
    { hostId: ExecutionHostId; setup: BotAgentSetup } | 'chat-default' | null
  >(null)
  const [intent, setIntent] = useState<BotPermissionIntent | undefined>(keptPermission)

  const hasExplicitMode = menu.defaultSetup !== undefined || menu.defaultHomeMode !== undefined
  const rawDefaultAgent = menu.defaultSetup?.agent ?? defaultAgent
  const resolvedMode: BotHomeMode =
    menu.defaultSetup?.homeMode ??
    menu.defaultHomeMode ??
    (rawDefaultAgent && !isBotNativeChatAgent(rawDefaultAgent) ? 'cli' : 'ui')
  const modeChoices = menu.choicesForMode ? menu.choicesForMode(resolvedMode) : choices
  const modeFallback = newBotAgent(modeChoices, rawDefaultAgent)
  const anyFallback = newBotAgent(choices, rawDefaultAgent)
  const fallback = modeFallback ?? anyFallback
  const chatDefaultAgent =
    fallback ??
    rawDefaultAgent ??
    choices[0] ??
    BOT_AGENTS.find((agent) => agent === menu.defaultAgent) ??
    BOT_AGENTS[0]
  const chatDefaultMode: BotHomeMode = !isBotNativeChatAgent(chatDefaultAgent)
    ? 'cli'
    : modeFallback || choices.length === 0 || modeChoices.includes(chatDefaultAgent)
      ? resolvedMode
      : resolvedMode === 'cli'
        ? 'ui'
        : 'cli'
  const sameDefaultTarget = chatDefaultAgent === rawDefaultAgent && chatDefaultMode === resolvedMode
  const fallbackAgentDefaults =
    !sameDefaultTarget && menu.defaultsForAgent ? menu.defaultsForAgent(chatDefaultAgent) : null
  const chatDefaultSetup = buildAgentSetup(
    chatDefaultAgent,
    hasExplicitMode,
    fallbackAgentDefaults?.homeMode ?? chatDefaultMode,
    sameDefaultTarget
      ? (menu.defaultSetup?.launch ?? menu.defaultLaunch)
      : fallbackAgentDefaults?.launch,
    sameDefaultTarget
      ? (menu.defaultSetup?.permissionMode ?? menu.defaultPermissionMode)
      : fallbackAgentDefaults?.permissionMode
  )

  const ownPick = picked === 'chat-default' || picked?.hostId === hostId
  const initialHere =
    initialAgent &&
    (choices.length === 0 ||
      (choices.includes(initialAgent) && (!runnable || runnable.includes(initialAgent))))
      ? initialAgent
      : undefined
  const initialSetup = initialHere
    ? initialHere === chatDefaultSetup.agent
      ? chatDefaultSetup
      : (() => {
          const perAgent = menu.defaultsForAgent?.(initialHere)
          return buildAgentSetup(
            initialHere,
            hasExplicitMode,
            perAgent?.homeMode ?? (!isBotNativeChatAgent(initialHere) ? 'cli' : chatDefaultMode),
            perAgent?.launch,
            perAgent?.permissionMode
          )
        })()
    : undefined

  const own =
    picked === 'chat-default'
      ? chatDefaultSetup
      : picked?.hostId === hostId
        ? picked.setup
        : (initialSetup ?? chatDefaultSetup)

  const followed: BotAgentSetup = (() => {
    if (choices.length === 0) {
      return own
    }
    if (menu.choicesForMode && own.homeMode) {
      if (menu.choicesForMode(own.homeMode).includes(own.agent)) {
        return own
      }
      if (choices.includes(own.agent)) {
        const alternateMode: BotHomeMode = own.homeMode === 'cli' ? 'ui' : 'cli'
        const perAgent = menu.defaultsForAgent?.(own.agent)
        return buildAgentSetup(
          own.agent,
          true,
          alternateMode,
          perAgent?.homeMode === alternateMode ? perAgent.launch : undefined,
          perAgent?.homeMode === alternateMode ? perAgent.permissionMode : own.permissionMode
        )
      }
      return chatDefaultSetup
    }
    return choices.includes(own.agent) ? own : chatDefaultSetup
  })()

  // Until the owner picks, `initialAgent` on this computer: kept, or swapped for its own as it lacks it.
  const initial =
    ownPick || !initialAgent || !runnable || choices.length === 0
      ? null
      : initialHere
        ? ('kept' as const)
        : ('swapped' as const)
  const setup = intent === undefined ? followed : withIntent(followed, intent)
  const defaultComparisonTarget =
    intent === 'inherit' ? withIntent(chatDefaultSetup, 'inherit') : chatDefaultSetup
  return {
    setup,
    initial,
    chatDefault: {
      /** Nothing chosen: the computer's default agent on the owner's chat defaults. An agent a
       *  card asked for is a choice, shown by name, even when it is that default. */
      chosen:
        initial !== 'kept' &&
        sameSetup(setup, defaultComparisonTarget) &&
        (intent === undefined || intent === 'inherit'),
      /** Drops the owner's agent, model, options and permission choices, a kept one included. */
      onChoose: () => {
        if (intent !== undefined) {
          setIntent('inherit')
        }
        setPicked('chat-default')
      }
    } satisfies BotAgentChatDefault,
    /** The permission Create writes for a kept one, even on an agent that can't offer it yet. */
    intent,
    /** Whether the owner picked an agent, model, option or permission, so leaving must confirm. */
    dirty: picked !== null,
    /** `permissionPicked` when the owner chose the permission, even the one already shown. */
    setSetup: (next: BotAgentSetup, permissionPicked = false) => {
      if (intent !== undefined) {
        setIntent(nextIntent(intent, setup, next, permissionPicked))
      }
      setPicked({ hostId, setup: next })
    },
    reset: () => {
      setIntent(keptPermission)
      setPicked(null)
    }
  }
}
