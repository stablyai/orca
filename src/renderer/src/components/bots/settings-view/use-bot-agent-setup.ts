import { useState } from 'react'
import { useAgentLaunchPickerInventory } from '@/components/agent/use-agent-launch-picker-inventory'
import { reconcileCodexBotLaunch } from '#shared/bots/chats/bot-launch'
import type { BotAgent } from '../../../../../shared/bot-types'
import type { BotAgentChatDefault, BotAgentSetup } from '../chats/BotAgentLaunchPicker'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentChatPermissionMode } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { newBotAgent } from '../../../../../shared/bots/settings/bot-agent-choices'
import type { BotAgentMenu } from './use-bot-agent-choices'

/** The owner's permission for the bot, whichever agent it ends up on: a mode, or the chats' own. */
export type BotPermissionIntent = AgentChatPermissionMode | 'inherit'

function offersPermissions(agent: BotAgent): boolean {
  return Boolean(agentChatPermissionModes(agent)?.modes.length)
}

/** The mode a bot with `intent` runs in on `agent`, as its chats resolve a saved override: the mode
 *  itself where the agent offers it, else Ask. None for the chats' own or an agent without modes. */
function effectiveMode(
  agent: BotAgent,
  intent: BotPermissionIntent
): AgentChatPermissionMode | undefined {
  const support = agentChatPermissionModes(agent)
  return support?.modes.length && intent !== 'inherit'
    ? savedChatPermissionMode(support, intent)
    : undefined
}

/** `setup` showing what `intent` runs as on its agent, so the picker never shows the chats' own for a
 *  kept mode the agent lacks. */
function withIntent(setup: BotAgentSetup, intent: BotPermissionIntent): BotAgentSetup {
  const { permissionMode: _shown, ...rest } = setup
  const mode = effectiveMode(setup.agent, intent)
  return mode ? { ...rest, permissionMode: mode } : rest
}

/** What a pick says about the owner's permission. A permission the owner chose is theirs, even the
 *  one already shown, and none chosen is the chats' own (so Use chat defaults clears a kept mode even
 *  on an agent with no permissions). Otherwise an agent with no permissions says nothing, and neither
 *  does a move to another agent that only dropped it, nor an edit (a model, an effort) that keeps the
 *  mode shown. Clearing the shown mode on the same agent chooses the chats' own. */
function nextIntent(
  intent: BotPermissionIntent,
  current: BotAgentSetup,
  next: BotAgentSetup,
  permissionPicked: boolean
): BotPermissionIntent {
  if (permissionPicked) {
    return next.permissionMode ?? 'inherit'
  }
  if (!offersPermissions(next.agent)) {
    return intent
  }
  if (next.agent !== current.agent) {
    return next.permissionMode && next.permissionMode !== effectiveMode(next.agent, intent)
      ? next.permissionMode
      : intent
  }
  if (!next.permissionMode) {
    return 'inherit'
  }
  return next.permissionMode === current.permissionMode ? intent : next.permissionMode
}

/** A new bot's agent, model and permissions on `hostId`. Follows that computer's default agent (else
 *  by priority) on its defaults, until the owner picks one it has; a pick made for another computer
 *  starts over, since its model and options may not be offered there.
 *  With `keptPermission` (a bot from a link), the owner's permission is kept apart from the agent:
 *  it starts there and follows every agent that offers it, until the owner picks another. */
export function useBotAgentSetup(
  { choices, defaultAgent }: Pick<BotAgentMenu, 'choices' | 'defaultAgent'>,
  hostId: ExecutionHostId,
  initialSetup?: Pick<BotAgentSetup, 'agent' | 'launch'>,
  keptPermission?: AgentChatPermissionMode,
  /** The agents this computer runs as it is now: an initial agent it would only install first
   *  isn't picked at first (the owner can still pick it). */
  runnable?: readonly BotAgent[]
) {
  // `chat-default`: the owner chose Chat default, so it follows each computer's default agent.
  const [picked, setPicked] = useState<
    { hostId: ExecutionHostId; setup: BotAgentSetup } | 'chat-default' | null
  >(null)
  const [intent, setIntent] = useState<BotPermissionIntent | undefined>(keptPermission)
  const fallback = newBotAgent(choices, defaultAgent)
  const chatDefaultAgent = fallback ?? defaultAgent ?? 'claude'
  const ownPick = picked === 'chat-default' || picked?.hostId === hostId
  const initialAgent = initialSetup?.agent
  const initialHere =
    initialAgent &&
    (choices.length === 0 ||
      (choices.includes(initialAgent) && (!runnable || runnable.includes(initialAgent))))
      ? initialSetup
      : undefined
  const own: BotAgentSetup =
    picked === 'chat-default'
      ? { agent: chatDefaultAgent }
      : picked?.hostId === hostId
        ? picked.setup
        : (initialHere ?? { agent: chatDefaultAgent })
  const followed = fallback && !choices.includes(own.agent) ? { agent: fallback } : own
  // Until the owner picks, `initialAgent` on this computer: kept, or swapped for its own as it lacks it.
  const initial =
    ownPick || !initialAgent || !runnable || choices.length === 0
      ? null
      : initialHere
        ? ('kept' as const)
        : ('swapped' as const)
  const setup = intent === undefined ? followed : withIntent(followed, intent)
  return {
    setup,
    initial,
    chatDefault: {
      /** Nothing chosen: the computer's default agent on the owner's chat defaults. An agent a
       *  card asked for is a choice, shown by name, even when it is that default. */
      chosen:
        initial !== 'kept' &&
        setup.agent === chatDefaultAgent &&
        !setup.launch &&
        !setup.permissionMode &&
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

export function useNewBotEffort(setup: BotAgentSetup, model: BotAgentMenu['model'], open: boolean) {
  const launch =
    setup.agent === 'codex' && setup.launch?.model && setup.launch.options?.effort
      ? setup.launch
      : undefined
  const inventory = useAgentLaunchPickerInventory(
    undefined,
    model,
    open && Boolean(launch),
    'codex'
  )
  const entry = inventory.find((row) => row.agent === 'codex')
  return {
    setup: {
      ...setup,
      launch: launch && entry ? reconcileCodexBotLaunch(launch, entry.catalog) : setup.launch
    },
    effortPending: Boolean(launch && (!entry?.catalogRead || entry.catalogRead === 'pending'))
  }
}
