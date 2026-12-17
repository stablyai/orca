import { appStoreActions } from '@/store/actions'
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
import { botAgentChoices, readyBotDefaultAgent } from '../../../../shared/bots/bot-agent-choices'
import { useWslHostDistro } from '@/components/wsl-host-mark/WslHostMark'

export type BotAgentMenu = {
  model: NewTabAgentMenuModel
  detectionFailed?: boolean
  refreshInventory?: () => Promise<unknown>
  choices: BotAgent[]
  /** The agent a new bot starts on among those it can start there without installing them first
   *  (`readyBotDefaultAgent`); while the menu loads, the host's default as known so far, so New bot
   *  doesn't open on another agent first. */
  defaultAgent: BotAgent | undefined
}

/** The host's agent menu, for the bot agent picker, and the agents a bot can be set to there. */
export function useBotAgentMenu(
  hostId: ExecutionHostId,
  open: boolean,
  current?: BotAgent,
  installedOnly = false
): BotAgentMenu {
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
  const {
    model,
    preferences,
    detection: inventory
  } = useAgentMenuObservation(home, open, detection, {
    offerAgentSetup: true,
    includeChatOnlyInstalled: true
  })
  // A failed local probe publishes an empty list, while detectionFailed
  // covers remote targets that never returned a list.
  // The menu observation above already subscribes to probe results and refresh state.
  const localFailed =
    open &&
    detection.kind === 'local' &&
    appStoreActions.readLocalAgentInventory(detection.worktreeId).state === 'failed'
  const hostDefault = preferences.defaultTuiAgent
  return {
    model,
    detectionFailed: inventory.detectionFailed || localFailed,
    refreshInventory: inventory.refresh,
    choices: botAgentChoices(model, current, installedOnly),
    defaultAgent:
      model.state === 'settled'
        ? readyBotDefaultAgent(model, model.defaultTuiAgent)
        : hostDefault && isBotAgent(hostDefault)
          ? hostDefault
          : undefined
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
