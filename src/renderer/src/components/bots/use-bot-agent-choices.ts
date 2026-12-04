import { useMemo } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import { isBotAgent, type BotAgent } from '../../../../shared/bot-types'
import { useAgentMenuObservation } from '../agent/launch-menu/use-new-tab-agent-menu-rows'
import type {
  AgentMenuRowsTarget,
  NewTabAgentMenuModel
} from '../agent/launch-menu/new-tab-agent-menu-model'
import {
  botAgentChoices,
  botAgentUnavailableHere,
  readyBotDefaultAgent,
  rowsKeepingBotAgent
} from '../../../../shared/bots/bot-agent-choices'
import type { ChatUnavailableReason } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { useWslHostDistro } from '@/components/wsl-host-mark/WslHostMark'

export type BotAgentMenu = {
  model: NewTabAgentMenuModel
  choices: BotAgent[]
  /** The agent a new bot starts on among those it can start there without installing them first
   *  (`readyBotDefaultAgent`); while the menu loads, the host's default as known so far, so New bot
   *  doesn't open on another agent first. */
  defaultAgent: BotAgent | undefined
}

/** The host's agent menu as a bot's folder workspace there sees it, and the host's agent preferences. */
function useBotHostAgentMenuObservation(hostId: ExecutionHostId, open: boolean) {
  // A bot lives in a folder workspace on its host.
  const home = useMemo<AgentMenuRowsTarget>(
    () => ({ workspace: { kind: 'folder', executionHostId: hostId } }),
    [hostId]
  )
  const detection = useMemo<AgentDetectionTarget>(() => {
    const target = botHostTarget(hostId)
    return target.kind === 'environment'
      ? { kind: 'runtime', environmentId: target.environmentId }
      : target
  }, [hostId])
  return useAgentMenuObservation(home, open, detection, { offerAgentSetup: true })
}

/** The host's agent menu, for the bot agent picker, and the agents a bot can be set to there. */
export function useBotAgentMenu(
  hostId: ExecutionHostId,
  open: boolean,
  current?: BotAgent,
  installedOnly = false
): BotAgentMenu {
  const { model, preferences } = useBotHostAgentMenuObservation(hostId, open)
  const hostDefault = preferences.defaultTuiAgent
  return {
    model,
    choices: botAgentChoices(model, current, installedOnly),
    defaultAgent:
      model.state === 'settled'
        ? readyBotDefaultAgent(model, model.defaultTuiAgent)
        : hostDefault && isBotAgent(hostDefault)
          ? hostDefault
          : undefined
  }
}

export type BotSettingsAgentMenu = Pick<BotAgentMenu, 'model' | 'choices'> & {
  /** Why the bot's own agent can't run here as it is now; none while it can or the menu loads. */
  unavailable: ChatUnavailableReason | 'off' | undefined
}

/** An existing bot's Settings picker: only the agents enabled in Agent settings and installed on the
 *  host, not the chats that would install one first. The bot's own agent is always offered, with a
 *  row of its own when the host has none, so the picker never hides or empties around it. */
export function useBotSettingsAgentMenu(
  hostId: ExecutionHostId,
  current: BotAgent
): BotSettingsAgentMenu {
  const { model: hostModel, preferences } = useBotHostAgentMenuObservation(hostId, true)
  return {
    model:
      hostModel.state === 'settled'
        ? { ...hostModel, rows: [...rowsKeepingBotAgent(hostModel.rows, current, hostId)] }
        : hostModel,
    choices: botAgentChoices(hostModel, current, true),
    unavailable: botAgentUnavailableHere(current, hostModel, preferences.disabledTuiAgents)
  }
}

/** The agents a bot can be set to on the host; see `botAgentChoices`. */
export function useBotAgentChoices(
  hostId: ExecutionHostId,
  open: boolean,
  current?: BotAgent
): BotAgent[] {
  return useBotAgentMenu(hostId, open, current).choices
}

/** New bot's menu: on a WSL host, whose install chats offer agents only Windows has, only installed agents. */
export function useNewBotAgentMenu(hostId: ExecutionHostId, open: boolean): BotAgentMenu {
  return useBotAgentMenu(hostId, open, undefined, useWslHostDistro(hostId) !== null)
}
