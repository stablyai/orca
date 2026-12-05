import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '../../../../shared/bot-types'
import { botLaunchSeedOptions } from '../../../../shared/bots/bot-launch'
import { blocksFolderWorkspaceActivation } from '../../../../shared/folder-workspaces/folder-workspace-path-status'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { pasteAgentLaunchPromptOnceReady } from '@/lib/agent-session/launch/prompt/launch-agent-tab-prompt-paste'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { findFolderWorkspaceOwner } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { botRefKey, botTarget, type BotRef } from '../bot-hosts'

const MAX_PENDING_KICKOFFS = 64
const MAX_CLI_HOME_TAB_ENTRIES = 256

type ActivateBotHome = (bot: Bot, options?: { providesInitialSurface?: boolean }) => boolean

type InFlightDetail = {
  handledPrompts: Set<string>
  resolvedTabId: string | null
}

const pendingKickoffPromptByBotKey = new Map<string, string>()
const cliHomeTabIdByRegistryKey = new Map<string, string>()
const inFlightCliHomeOpenByKey = new Map<string, Promise<boolean>>()
const inFlightDetailByPromise = new WeakMap<Promise<boolean>, InFlightDetail>()

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  map.delete(key)
  if (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value
    if (oldestKey !== undefined) {
      map.delete(oldestKey)
    }
  }
  map.set(key, value)
}

function botCliHomeRegistryPrefix(bot: BotRef): string {
  return `${runtimeTargetEnvironmentId(botTarget(bot)) ?? bot.hostId}:${botRefKey(bot)}:`
}

function botCliHomeRegistryKey(bot: Pick<Bot, 'id' | 'hostId' | 'folderWorkspaceId'>): string {
  return `${botCliHomeRegistryPrefix(bot)}${folderWorkspaceKey(bot.folderWorkspaceId)}`
}

export function stashPendingBotKickoffPrompt(bot: BotRef, kickoffPrompt: string | undefined): void {
  if (kickoffPrompt?.trim()) {
    const key = botRefKey(bot)
    setBoundedMapEntry(pendingKickoffPromptByBotKey, key, kickoffPrompt, MAX_PENDING_KICKOFFS)
  }
}

export function consumePendingBotKickoffPrompt(bot: BotRef): string | undefined {
  const key = botRefKey(bot)
  const prompt = pendingKickoffPromptByBotKey.get(key)
  pendingKickoffPromptByBotKey.delete(key)
  return prompt
}

export function clearPendingBotKickoffPrompt(bot: BotRef): void {
  pendingKickoffPromptByBotKey.delete(botRefKey(bot))
}

function isBotWithCliHome(bot: BotRef): bot is Bot {
  return 'folderWorkspaceId' in bot && 'agent' in bot
}

function isSessionRestoredTab(tab: TerminalTab): boolean {
  return !tab.launchAgent && Boolean(tab.restoredFromSession)
}

export function clearBotCliHomeTabCache(bot: BotRef): void {
  const prefix = botCliHomeRegistryPrefix(bot)
  for (const map of [cliHomeTabIdByRegistryKey, inFlightCliHomeOpenByKey]) {
    for (const key of map.keys()) {
      if (key.startsWith(prefix)) {
        map.delete(key)
      }
    }
  }
}

export function closeBotCliHomeTab(bot: BotRef): void {
  const state = useAppStore.getState()
  const prefix = botCliHomeRegistryPrefix(bot)
  const tabIdsToClose = new Set<string>()
  for (const [key, tabId] of cliHomeTabIdByRegistryKey.entries()) {
    if (key.startsWith(prefix)) {
      const liveTabs = state.tabsByWorktree[key.slice(prefix.length)] ?? []
      if (liveTabs.some((tab) => tab.id === tabId)) {
        tabIdsToClose.add(tabId)
      }
    }
  }
  if (isBotWithCliHome(bot)) {
    const wId = folderWorkspaceKey(bot.folderWorkspaceId)
    const existing = resolveExistingBotCliHomeTab(state, bot, wId)
    if (existing) {
      tabIdsToClose.add(existing.id)
    }
  }
  clearBotCliHomeTabCache(bot)
  for (const tabId of tabIdsToClose) {
    state.closeTab(tabId, { preserveWorktreeSelection: true })
  }
}

function rememberCliHomeTabId(registryKey: string, tabId: string): void {
  setBoundedMapEntry(cliHomeTabIdByRegistryKey, registryKey, tabId, MAX_CLI_HOME_TAB_ENTRIES)
}

export function resolveExistingBotCliHomeTab(
  state: AppState,
  bot: Bot,
  worktreeId: string
): TerminalTab | null {
  const registryKey = botCliHomeRegistryKey(bot)
  const liveTabs = state.tabsByWorktree[worktreeId] ?? []
  if (liveTabs.length === 0) {
    cliHomeTabIdByRegistryKey.delete(registryKey)
    return null
  }
  const cachedTabId = cliHomeTabIdByRegistryKey.get(registryKey)
  if (cachedTabId) {
    const cachedTab = liveTabs.find((tab) => tab.id === cachedTabId)
    if (cachedTab && (cachedTab.launchAgent === bot.agent || isSessionRestoredTab(cachedTab))) {
      return cachedTab
    }
    cliHomeTabIdByRegistryKey.delete(registryKey)
  }
  const activeTabId =
    state.activeTabIdByWorktree[worktreeId] ??
    (state.activeWorktreeId === worktreeId ? state.activeTabId : null)
  const activeTab = activeTabId ? liveTabs.find((tab) => tab.id === activeTabId) : undefined
  const matchingTab =
    liveTabs.find((tab) => tab.launchAgent === bot.agent) ??
    (activeTab && isSessionRestoredTab(activeTab) ? activeTab : liveTabs.find(isSessionRestoredTab))
  if (matchingTab) {
    rememberCliHomeTabId(registryKey, matchingTab.id)
    return matchingTab
  }
  return null
}

function buildBotCliLaunchSessionOptions(bot: Bot): Record<string, string> | undefined {
  const merged: Record<string, string> = {
    ...botLaunchSeedOptions(bot.launch),
    ...(bot.permissionMode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: bot.permissionMode } : {})
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

function focusCliHomeTerminalTab(worktreeId: string, tabId: string): void {
  useAppStore.getState().setActiveTabType('terminal', worktreeId)
  useAppStore.getState().setActiveTab(tabId)
}

function deliverPrompt(bot: Bot, wId: string, tabId: string, text: string, submit: boolean): void {
  void pasteAgentLaunchPromptOnceReady({
    worktreeId: wId,
    tabId,
    agent: bot.agent,
    content: text,
    submit,
    prompt: text
  }).catch((err: unknown) => console.error('Failed to deliver prompt to bot CLI home tab:', err))
}

export type OpenBotCliHomeTabOptions = {
  draft?: string
  kickoffPrompt?: string
  forceNewTab?: boolean
}

export async function openBotCliHomeTab(
  bot: Bot,
  activateHome: ActivateBotHome,
  options?: OpenBotCliHomeTabOptions
): Promise<boolean> {
  cancelPendingBotThreadOpen()
  const stashedKickoffPrompt = consumePendingBotKickoffPrompt(bot)
  const explicitKickoffPrompt = options?.kickoffPrompt?.trim() ? options.kickoffPrompt : undefined
  const kickoffPrompt = explicitKickoffPrompt ?? stashedKickoffPrompt
  const draftPrompt = options?.draft?.trim() ? options.draft : undefined
  const promptToDeliver = kickoffPrompt?.trim() || draftPrompt?.trim()
  const submitPrompt = Boolean(kickoffPrompt?.trim())
  const promptKey = promptToDeliver ? `${submitPrompt ? 'submit' : 'draft'}:${promptToDeliver}` : ''
  const registryKey = botCliHomeRegistryKey(bot)
  const inFlightKey = `${registryKey}:${bot.agent}`
  const restoreStashed = (): void => {
    if (!explicitKickoffPrompt && stashedKickoffPrompt) {
      stashPendingBotKickoffPrompt(bot, stashedKickoffPrompt)
    }
  }

  const existingOpen = options?.forceNewTab ? undefined : inFlightCliHomeOpenByKey.get(inFlightKey)
  if (existingOpen) {
    const existingDetail = inFlightDetailByPromise.get(existingOpen)
    if (!(await existingOpen)) {
      restoreStashed()
      return false
    }
    if (promptToDeliver && !existingDetail?.handledPrompts.has(promptKey)) {
      existingDetail?.handledPrompts.add(promptKey)
      const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
      const tabId =
        resolveExistingBotCliHomeTab(useAppStore.getState(), bot, worktreeId)?.id ??
        existingDetail?.resolvedTabId
      if (tabId) {
        deliverPrompt(bot, worktreeId, tabId, promptToDeliver, submitPrompt)
      }
    }
    return true
  }

  const detail: InFlightDetail = {
    handledPrompts: new Set(promptKey ? [promptKey] : []),
    resolvedTabId: null
  }
  const openPromise = (async (): Promise<boolean> => {
    const runtimeEnvironmentId = runtimeTargetEnvironmentId(botTarget(bot))
    await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId })
    const state = useAppStore.getState()
    const owner = findFolderWorkspaceOwner(state, bot.folderWorkspaceId, bot.hostId)
    const folderWorkspace = selectFolderWorkspaces(state).find((workspace) => workspace === owner)
    const scope = { scope: 'folder-workspace' as const, folderWorkspaceId: bot.folderWorkspaceId }
    const pathStatus = folderWorkspace
      ? state.getFreshFolderWorkspacePathStatus(scope, { runtimeEnvironmentId })
      : null
    if (!folderWorkspace || (pathStatus && blocksFolderWorkspaceActivation(pathStatus))) {
      restoreStashed()
      return folderWorkspace ? activateHome(bot) : false
    }

    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    const existing = !options?.forceNewTab && resolveExistingBotCliHomeTab(state, bot, worktreeId)
    if (existing) {
      state.setActiveTabForWorktree(worktreeId, existing.id)
      state.setActiveTabType('terminal', worktreeId)
      if (!activateHome(bot, { providesInitialSurface: true })) {
        restoreStashed()
        return false
      }
      focusCliHomeTerminalTab(worktreeId, existing.id)
      if (promptToDeliver) {
        deliverPrompt(bot, worktreeId, existing.id, promptToDeliver, submitPrompt)
      }
      detail.resolvedTabId = existing.id
      return true
    }

    const sessionOptions = buildBotCliLaunchSessionOptions(bot)
    const prompt = kickoffPrompt ?? draftPrompt
    // Seed the CLI agent tab before folder activation so initial-terminal seeding sees a renderable surface.
    const launchOutcome = launchAgentInNewTabWithOutcome({
      requestId: createNonSecureContextUuid(),
      requestedSurface: 'terminal',
      agent: bot.agent,
      worktreeId,
      workspaceExecutionHostId: bot.hostId,
      selectedExecutionHostId: bot.hostId,
      initialCwd: folderWorkspace.folderPath,
      ...(sessionOptions ? { sessionOptions } : {}),
      ...(prompt ? { prompt, promptDelivery: kickoffPrompt ? 'auto-submit' : 'draft' } : {}),
      pendingActivationSpawn: true
    })
    if (!launchOutcome || 'refused' in launchOutcome) {
      return false
    }
    const localTabId =
      launchOutcome.surface.kind === 'local-terminal' ? launchOutcome.surface.tabId : null
    if (localTabId) {
      rememberCliHomeTabId(registryKey, localTabId)
      useAppStore.getState().setActiveTabForWorktree(worktreeId, localTabId)
    }
    if (!activateHome(bot, { providesInitialSurface: true })) {
      return false
    }
    if (localTabId) {
      focusCliHomeTerminalTab(worktreeId, localTabId)
      detail.resolvedTabId = localTabId
      return true
    }

    useAppStore.getState().setActiveTabType('terminal', worktreeId)
    const completion = await launchOutcome.terminalCompletion
    if (completion?.outcome?.status === 'failed') {
      return false
    }
    const tabs = useAppStore.getState().tabsByWorktree[worktreeId] ?? []
    const mirrored =
      (completion?.tabId ? tabs.find((tab) => tab.id === completion.tabId) : undefined) ??
      tabs.find((tab) => tab.launchAgent === bot.agent)
    const resolvedTabId = mirrored?.id ?? completion?.tabId
    if (resolvedTabId) {
      rememberCliHomeTabId(registryKey, resolvedTabId)
      detail.resolvedTabId = resolvedTabId
    }
    if (mirrored) {
      focusCliHomeTerminalTab(worktreeId, mirrored.id)
    }
    return true
  })()

  inFlightCliHomeOpenByKey.set(inFlightKey, openPromise)
  inFlightDetailByPromise.set(openPromise, detail)
  try {
    return await openPromise
  } finally {
    if (inFlightCliHomeOpenByKey.get(inFlightKey) === openPromise) {
      inFlightCliHomeOpenByKey.delete(inFlightKey)
    }
  }
}

export async function resetBotCliHomeTab(bot: Bot, activateHome: ActivateBotHome): Promise<void> {
  closeBotCliHomeTab(bot)
  clearPendingBotKickoffPrompt(bot)
  await openBotCliHomeTab(bot, activateHome, { forceNewTab: true })
}
