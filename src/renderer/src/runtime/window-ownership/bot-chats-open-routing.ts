import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { BotOpenRequest } from '../../../../shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botThreadOpenRevision } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { chatOpenIntentRevision } from '@/lib/agent-session/open/chat-open-intent'
import {
  openBotChatsTab,
  openBotConnectorsTab,
  openBotSettings,
  showBotChatsOpenFailedToast
} from '@/components/bots/bot-settings-open'
import { openBotItemNumber } from '@/components/bots/items/bot-item-open'
import { openBotHome } from '@/lib/bot-catalog'
import { sayBotItemNotOpened } from '@/lib/bot-link-open'
import { waitForWorkspaceSessionReady } from '@/lib/workspace/activation/worktree-agent-activation-gate'
import { runFromOwnerRouting } from '@/lib/workspace/ownership/route-bot-open'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

let nextArrivalSeq = 0
let lastCommittedArrivalSeq = 0
let committingArrivalSeq: number | null = null

type PendingItemNumberLookup = {
  readonly controller: AbortController
  readonly arrivalSeq: number
}
const activeItemNumberAborts = new Set<PendingItemNumberLookup>()

export function nextRoutedArrivalSeq(): number {
  nextArrivalSeq += 1
  return nextArrivalSeq
}

export function isRoutedRequestCurrent(arrivalSeq: number): boolean {
  return arrivalSeq > lastCommittedArrivalSeq
}

/** Marks that a routed open committed local navigation, cancelling older in-flight item-number lookups. */
export function commitRoutedNavigation(arrivalSeq: number): void {
  if (arrivalSeq > lastCommittedArrivalSeq) {
    lastCommittedArrivalSeq = arrivalSeq
  }
  for (const entry of activeItemNumberAborts) {
    if (entry.arrivalSeq < arrivalSeq) {
      entry.controller.abort()
      activeItemNumberAborts.delete(entry)
    }
  }
}

/** Tags synchronous routed navigation commits so newer waiters ignore store changes from older routed opens. */
export function withRoutedCommit<T>(arrivalSeq: number, action: () => T): T {
  const previous = committingArrivalSeq
  committingArrivalSeq = arrivalSeq
  try {
    return action()
  } finally {
    committingArrivalSeq = previous
  }
}

export function isGuardedRoutedTarget(target: BotOpenRequest['target']): boolean {
  return (
    target.kind === 'home' ||
    target.kind === 'item' ||
    target.kind === 'itemNumber' ||
    target.kind === 'settings' ||
    target.kind === 'connectors' ||
    target.kind === 'people'
  )
}

/** Applies routed panel opens (`settings`, `connectors`, `people`) and commits navigation on success. */
export function applyRoutedPanelOpen(
  bot: Bot,
  target: Extract<BotOpenRequest['target'], { kind: 'settings' | 'connectors' | 'people' }>,
  arrivalSeq: number
): void {
  const opened = withRoutedCommit(arrivalSeq, () =>
    runFromOwnerRouting(() => {
      if (target.kind === 'settings') {
        openBotSettings(bot.id, target.place)
        return true
      }
      if (target.kind === 'connectors') {
        return openBotConnectorsTab(bot, target.entryKey)
      }
      if (!openBotHome(bot)) {
        return false
      }
      const store = useAppStore.getState()
      store.setRightSidebarTab('bot-people')
      store.setRightSidebarOpen(true)
      return true
    })
  )
  if (opened) {
    commitRoutedNavigation(arrivalSeq)
  }
}

/** Resolves a routed `itemNumber` target while aborting if a newer routed navigation commits first. */
export async function applyRoutedItemNumberOpen(
  bot: Bot,
  number: number,
  arrivalSeq: number
): Promise<void> {
  if (!isRoutedRequestCurrent(arrivalSeq)) {
    return
  }
  const entry: PendingItemNumberLookup = { controller: new AbortController(), arrivalSeq }
  activeItemNumberAborts.add(entry)
  let openedLocalPage = false
  const openLocalPage = (pageBot: Bot): boolean => {
    if (entry.controller.signal.aborted || !isRoutedRequestCurrent(arrivalSeq)) {
      return false
    }
    const opened = withRoutedCommit(arrivalSeq, () => openBotHome(pageBot))
    if (opened) {
      openedLocalPage = true
    }
    return opened
  }
  try {
    const outcome = await openBotItemNumber({ bot, group: false }, number, openLocalPage, {
      always: bot,
      fromOwnerRouting: true,
      signal: entry.controller.signal
    })
    if (entry.controller.signal.aborted || !isRoutedRequestCurrent(arrivalSeq)) {
      return
    }
    if (outcome === 'opened') {
      if (openedLocalPage) {
        commitRoutedNavigation(arrivalSeq)
      }
    } else if (outcome !== 'cancelled') {
      sayBotItemNotOpened(outcome, bot.hostId)
    }
  } finally {
    activeItemNumberAborts.delete(entry)
  }
}

const NAVIGATION_KEYS = [
  'workspaceSessionReady',
  'terminalStartupRestorationReady',
  'activeOrcaProfileId',
  'activeView',
  'activeWorktreeId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activePendingCreationId'
] as const

function snapshotNavigation() {
  const state = useAppStore.getState()
  return {
    workspaceSessionReady: state.workspaceSessionReady,
    terminalStartupRestorationReady: state.terminalStartupRestorationReady,
    activeOrcaProfileId: state.activeOrcaProfileId,
    activeView: state.activeView,
    activeWorktreeId: state.activeWorktreeId,
    activeWorkspaceKey: state.activeWorkspaceKey,
    activeWorkspaceExecutionHostId: state.activeWorkspaceExecutionHostId,
    activePendingCreationId: state.activePendingCreationId
  }
}

/**
 * Applies a routed `{ kind: 'chats' }` request while discarding it if the user navigates elsewhere
 * during startup readiness or bot catalog refresh, and surfacing failures if it cannot be applied.
 */
export async function applyRoutedBotChatsOpen(
  request: BotOpenRequest,
  resolveTargetBot: (request: BotOpenRequest) => Promise<Bot | null>,
  arrivalSeq: number
): Promise<void> {
  const initialLinks = botThreadOpenRevision()
  const initialChatIntents = chatOpenIntentRevision()
  let previous = snapshotNavigation()
  let navigatedAway = false
  let openingHome = false
  const unsubscribe = subscribeAppStoreKeys(NAVIGATION_KEYS, () => {
    const state = snapshotNavigation()
    const prior = previous
    previous = state
    if (committingArrivalSeq !== null && committingArrivalSeq < arrivalSeq) {
      return
    }
    const readinessTransition =
      (!prior.workspaceSessionReady && state.workspaceSessionReady) ||
      (!prior.terminalStartupRestorationReady && state.terminalStartupRestorationReady)
    if (readinessTransition) {
      return
    }
    const navChanged =
      (prior.activeOrcaProfileId != null &&
        state.activeOrcaProfileId !== prior.activeOrcaProfileId) ||
      state.activeView !== prior.activeView ||
      state.activeWorktreeId !== prior.activeWorktreeId ||
      (state.activeWorkspaceKey ?? state.activeWorktreeId) !==
        (prior.activeWorkspaceKey ?? prior.activeWorktreeId) ||
      state.activeWorkspaceExecutionHostId !== prior.activeWorkspaceExecutionHostId ||
      state.activePendingCreationId !== prior.activePendingCreationId
    if (!navChanged) {
      return
    }
    if (
      openingHome &&
      state.activeWorktreeId === request.homeWorkspaceKey &&
      (state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID) === request.hostId &&
      !(prior.activeView === 'terminal' && state.activeView !== 'terminal')
    ) {
      return
    }
    navigatedAway = true
  })
  const duringOpenCurrent = (): boolean =>
    !navigatedAway && isRoutedRequestCurrent(arrivalSeq) && botThreadOpenRevision() === initialLinks
  const preOpenCurrent = (): boolean =>
    duringOpenCurrent() && chatOpenIntentRevision() === initialChatIntents
  try {
    const ready = await waitForWorkspaceSessionReady()
    if (!preOpenCurrent()) {
      return
    }
    const bot = ready ? await resolveTargetBot(request) : null
    if (!preOpenCurrent()) {
      return
    }
    if (!bot || folderWorkspaceKey(bot.folderWorkspaceId) !== request.homeWorkspaceKey) {
      showBotChatsOpenFailedToast()
      return
    }
    openingHome = true
    const opening = withRoutedCommit(arrivalSeq, () =>
      runFromOwnerRouting(() =>
        openBotChatsTab(bot, () => commitRoutedNavigation(arrivalSeq), {
          current: duringOpenCurrent,
          reportFailure: true
        })
      )
    )
    await opening
  } finally {
    unsubscribe()
  }
}
