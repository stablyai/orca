import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { useMobileNativeChatModelDiscovery } from './use-mobile-native-chat-model-discovery'
import { getAgentSessionOptionCatalog } from '../../../../../../src/shared/agent-session/options/agent-session-option-catalog'
import { optionCatalogAgent } from '../../../../../../src/shared/agent-session/options/option-catalog-agent'
import type { AgentSessionOptionCatalog } from '../../../../../../src/shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type { AgentSessionConversationCommand } from '../../../../../../src/shared/agent-session/conversation-context/agent-session-conversation-command'
import { useCallback, useMemo, useState } from 'react'
import type { AgentStatusEntry } from '../../../../../../src/shared/agent-status/contracts/agent-status-types'
import type {
  SessionOptionDescriptor,
  SessionOptionValue,
  SessionOptionsSurface
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import { createNativeChatTurnNotedOptionPicksHook } from '../../../../../../src/shared/native-chat/input/session-options/use-native-chat-turn-noted-option-picks'
import { mobileNativeChatScopeKey } from '../../conversation/mobile-native-chat-scope-key'
import type { MobileNativeChatSendOutcome } from '../../composer/delivery/mobile-native-chat-send'
import type { MobileNativeChatCommandOptions } from '../../composer/delivery/mobile-native-chat-command-write'
import type { MobileNativeChatSessionOptionPickersProps } from './MobileNativeChatSessionOptionPickers'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import {
  useMobileNativeChatSessionOptions,
  type MobileNativeChatSessionOptionsController
} from './use-mobile-native-chat-session-options'

const useNativeChatTurnNotedOptionPicks = createNativeChatTurnNotedOptionPicksHook({
  useCallback,
  useMemo,
  useState
})

const isRefusedWrite = (applied: boolean): boolean => !applied

function isAuthoritativeListing(catalog: AgentSessionOptionCatalog | null): boolean {
  return catalog?.listModels !== undefined && catalog.discoveredModelsAreAuthoritative === true
}

function supportsMobileModelDiscovery(
  agent: string | null,
  catalog: AgentSessionOptionCatalog | null
): boolean {
  return (
    catalog?.listModels !== undefined &&
    (isAuthoritativeListing(catalog) || (agent !== null && optionCatalogAgent(agent) === 'claude'))
  )
}

export function useMobileNativeChatSessionOptionController(args: {
  client?: RpcClient | null
  activeChatStructured: boolean
  activeSessionTabId: string | null
  agent: string | null
  /** Options the host launched this tab's agent with, while nobody has typed into it. */
  appliedSessionOptions?: Record<string, SessionOptionValue>
  dispatchCommand: (
    text: string,
    options?: MobileNativeChatCommandOptions
  ) => Promise<MobileNativeChatSendOutcome>
  hostId: string
  connected?: boolean
  hostCapabilities?: readonly string[] | null
  isTabChatView: (tabId: string) => boolean
  isWorking: boolean
  /** The terminal turn still runs, approval and question waits included; held picks wait for it. */
  terminalTurnActive?: boolean
  /** The terminal agent's status row: its model, live effort and session, as desktop reads them. */
  reportedStatus?: Pick<AgentStatusEntry, 'model' | 'modelSwitchCommand' | 'providerSession'> | null
  structured: {
    optionSurface?: SessionOptionsSurface
    conversationCommands?: readonly AgentSessionConversationCommand[]
    compactInstructions?: boolean
    optionPickerRequest?: { id: string; sequence: number } | null
    snapshot: SessionOptionDescriptor[]
    pendingId: string | null
    appliesOnAttach?: boolean
    heldPick?: boolean
    harnessSwitch?: MobileStructuredHarnessSwitch
    setOption: MobileNativeChatSessionOptionsController['setOption']
    invokeAction: (id: string) => Promise<boolean>
  }
  toggleTabChatView: (tabId: string) => void
  worktreeId: string
  onOptionError?: (message: string) => void
}): {
  nativeChatSessionOptions: MobileNativeChatSessionOptionPickersProps | null
  recordCommand: (command: string) => void
} {
  const {
    activeChatStructured,
    activeSessionTabId,
    agent,
    dispatchCommand,
    hostId,
    isTabChatView,
    isWorking,
    reportedStatus,
    structured,
    toggleTabChatView,
    worktreeId
  } = args
  const {
    invokeAction: invokeStructuredAction,
    pendingId: structuredPendingId,
    setOption: setStructuredOption,
    snapshot: structuredSnapshot
  } = structured

  const handleAgentPicker = useCallback(() => {
    if (activeSessionTabId && isTabChatView(activeSessionTabId)) {
      toggleTabChatView(activeSessionTabId)
    }
  }, [activeSessionTabId, isTabChatView, toggleTabChatView])

  const client = args.client ?? null
  // Approval and question waits still hold the terminal turn while isWorking is false.
  const terminalTurnActive = args.terminalTurnActive ?? isWorking
  const catalog = agent ? getAgentSessionOptionCatalog(agent) : null
  const { models: discoveredModels, demand: demandModelCatalog } =
    useMobileNativeChatModelDiscovery({
      client,
      agent,
      hostId,
      worktreeId,
      isWorking: terminalTurnActive,
      // Subscribe to cached host models and allow picker demand; only authoritative catalogs (e.g. OMP) fetch on mount.
      enabled:
        !activeChatStructured &&
        activeSessionTabId !== null &&
        agent !== null &&
        supportsMobileModelDiscovery(agent, catalog),
      eager: isAuthoritativeListing(catalog)
    })
  const scopeKey = mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId)
  const sessionOptions = useMobileNativeChatSessionOptions({
    discoveredModels,
    modelSwitchCommand: reportedStatus?.modelSwitchCommand,
    agent: activeChatStructured ? null : agent,
    appliedSessionOptions: args.appliedSessionOptions,
    scopeKey,
    reportedModel: reportedStatus?.model ?? null,
    reportedEffort: reportedStatus?.providerSession?.effort,
    reportingSessionId: reportedStatus?.providerSession?.id,
    isWorking: terminalTurnActive,
    dispatchCommand,
    onAgentPicker: handleAgentPicker,
    onOptionError: args.onOptionError
  })
  const noted = useNativeChatTurnNotedOptionPicks({
    scope: activeChatStructured
      ? mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId)
      : null,
    isWorking,
    snapshot: structuredSnapshot,
    setOption: setStructuredOption,
    refused: isRefusedWrite
  })
  // Kept with nothing to pick (OMP lists no models): the "/" menu reads the chat's commands from it.
  const structuredController = useMemo<MobileNativeChatSessionOptionsController | null>(
    () =>
      activeChatStructured
        ? {
            snapshot: noted.snapshot,
            optionPickerRequest: structured.optionPickerRequest,
            optionSurface: structured.optionSurface,
            conversationCommands: structured.conversationCommands,
            compactInstructions: structured.compactInstructions,
            pendingId: structuredPendingId,
            appliesOnAttach: structured.appliesOnAttach,
            heldPick: structured.heldPick,
            setOption: noted.setOption,
            invokeAction: invokeStructuredAction,
            recordCommand: () => {}
          }
        : null,
    [
      activeChatStructured,
      invokeStructuredAction,
      noted.setOption,
      noted.snapshot,
      structuredPendingId,
      structured.appliesOnAttach,
      structured.heldPick,
      structured.compactInstructions,
      structured.conversationCommands,
      structured.optionPickerRequest,
      structured.optionSurface
    ]
  )
  const terminalOptionSurface = useMemo<SessionOptionsSurface | undefined>(
    () =>
      sessionOptions.optionSurface
        ? { ...sessionOptions.optionSurface, demandModelCatalog }
        : undefined,
    [demandModelCatalog, sessionOptions.optionSurface]
  )
  const terminalController = useMemo<MobileNativeChatSessionOptionsController>(
    () =>
      terminalOptionSurface
        ? { ...sessionOptions, optionSurface: terminalOptionSurface }
        : sessionOptions,
    [sessionOptions, terminalOptionSurface]
  )
  const nativeChatSessionOptions = useMemo<MobileNativeChatSessionOptionPickersProps | null>(
    () =>
      activeChatStructured
        ? structuredController
          ? {
              controller: structuredController,
              scopeKey,
              ...(structured.harnessSwitch
                ? {
                    harnessSwitch: structured.harnessSwitch,
                    harnessSwitchContext: {
                      client,
                      hostId,
                      worktreeId,
                      connected: args.connected === true,
                      hostCapabilities: args.hostCapabilities ?? null
                    }
                  }
                : {})
            }
          : null
        : terminalController.snapshot.length > 0
          ? { controller: terminalController }
          : null,
    [
      activeChatStructured,
      args.connected,
      args.hostCapabilities,
      client,
      hostId,
      scopeKey,
      structured.harnessSwitch,
      structuredController,
      terminalController,
      worktreeId
    ]
  )

  return { nativeChatSessionOptions, recordCommand: sessionOptions.recordCommand }
}
