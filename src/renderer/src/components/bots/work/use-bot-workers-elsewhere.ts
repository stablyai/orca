// A bot's live workers in workspaces that aren't its own, such as a project's existing worktree. Other
// agents there aren't the bot's, so each worker counts by the chat that started it and by its own state.
import { useMemo, useState } from 'react'
import { agentRowFields } from '@/components/sidebar/workspace-card/activity/worktree-agent-host-ownership'
import { saysWhoseWork, useAllBotOwnWork } from '@/lib/bot-own-work'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { getAgentPaneExecutionHost } from '@/store/slices/agent-status/pane-authority/agent-pane-execution-host'
import type { AppState } from '@/store/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import {
  hasUnsettledOrchestrationDispatch,
  isRestoredLineage,
  type AgentStatusEntry
} from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '#shared/bot-types'
import { botOthersWorkScope } from '#shared/bots/sharing/bot-others-work'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { agentStatusWaits } from '../chats/bot-waiting-panes'
import { useLiveWorkspaceStatuses } from './use-bot-worker-statuses'

type Pane = {
  paneKey: string
  dispatchId?: string
  worktreeId?: string
  hostId?: ExecutionHostId
}
type LiveWorker = Pane & {
  worktreeId: string
  status: 'permission' | 'working'
  /** Who started it, then who started that one. */
  startedBy: Pane[]
}

const NO_WORKERS: readonly LiveWorker[] = []
const liveWorkerFields = [...agentRowFields, 'agentStatusEpoch'] as const

const dispatchOf = (entry: AgentStatusEntry | undefined) => {
  const dispatch = entry?.orchestration
  return dispatch && hasUnsettledOrchestrationDispatch(dispatch) && !isRestoredLineage(dispatch)
    ? dispatch
    : undefined
}

type LiveWorkerState = Pick<AppState, (typeof liveWorkerFields)[number]>

function readLiveWorkers(state: LiveWorkerState): readonly LiveWorker[] {
  const statuses = state.agentStatusByPaneKey
  const now = Date.now()
  const workers: LiveWorker[] = []
  for (const entry of statuses.values()) {
    const { paneKey, worktreeId } = entry
    const dispatch = dispatchOf(entry)
    const waits = agentStatusWaits(entry)
    const live = (waits || entry.state === 'working') && !entry.paneSleep
    if (!dispatch || !worktreeId || !live || !isAgentStatusFresh(entry, now)) {
      continue
    }
    const host = parseExecutionHostId(getAgentPaneExecutionHost(state, paneKey, entry))
    const seen = new Set([paneKey])
    const startedBy: LiveWorker['startedBy'] = []
    let parent = dispatch.parentPaneKey
    while (parent && !seen.has(parent)) {
      seen.add(parent)
      const above = statuses.get(parent)
      const aboveDispatch = dispatchOf(above)
      startedBy.push({
        paneKey: parent,
        dispatchId: aboveDispatch?.dispatchId,
        worktreeId: above?.worktreeId,
        // One with no row and no tab left ran on the worker's server.
        hostId: parseExecutionHostId(
          getAgentPaneExecutionHost(
            state,
            parent,
            above,
            undefined,
            host?.kind === 'runtime' ? host.id : undefined
          )
        )?.id
      })
      parent = aboveDispatch?.parentPaneKey
    }
    const status = waits ? 'permission' : 'working'
    workers.push({
      paneKey,
      worktreeId,
      hostId: host?.id,
      dispatchId: dispatch.dispatchId,
      status,
      startedBy
    })
  }
  return workers
}

type LiveWorkersRead = {
  state: WeakRef<LiveWorkerState>
  workers: readonly LiveWorker[]
  key: string
}
let latest: LiveWorkersRead | undefined

// Every palette line reads the workers, so one pass over the agents serves them all.
function sharedLiveWorkers(state: LiveWorkerState): LiveWorkersRead {
  const seen = latest?.state.deref()
  if (latest && seen && liveWorkerFields.every((field) => seen[field] === state[field])) {
    return latest
  }
  const workers = readLiveWorkers(state)
  latest = { state: new WeakRef(state), workers, key: JSON.stringify(workers) }
  return latest
}

function createLiveWorkersSelector() {
  let previous: LiveWorkersRead | undefined
  return (state: LiveWorkerState) => {
    const next = sharedLiveWorkers(state)
    // The same list until a worker in it changes, so a status tick re-renders no bot row.
    if (previous?.key !== next.key) {
      previous = next
    }
    return previous.workers
  }
}

/** Each bot's workers outside its Home and `counted`, the workspaces whose own status counts, in
 *  `homes` order. None until its host says whose work is whose, nor while another window shows it. */
export function useBotsWorkersElsewhere(
  homes: readonly { bot: Bot | null; home: FolderWorkspace }[],
  counted: readonly (readonly { id: string }[])[]
): (readonly LiveWorker[])[] {
  const [selectLiveWorkers] = useState(createLiveWorkersSelector)
  const workers = useAppStoreFieldsWhen(
    homes.length > 0,
    liveWorkerFields,
    selectLiveWorkers,
    NO_WORKERS
  )
  const ownWork = useAllBotOwnWork(homes.length > 0)
  const ownership = useWindowOwnershipSnapshot()
  // Leaves out the workspaces whose own server is down.
  const reachable = useLiveWorkspaceStatuses(
    useMemo(() => [...new Set(workers.map((worker) => worker.worktreeId))], [workers])
  )
  return useMemo(
    () =>
      homes.map(({ bot, home }, index) => {
        const homeKey = folderWorkspaceKey(home.id)
        const answers = bot ? ownWork.get(bot.hostId) : undefined
        if (
          !bot ||
          !answers ||
          !saysWhoseWork(answers) ||
          !isWorkspaceOwnedByThisWindow(homeKey, bot.hostId, ownership)
        ) {
          return NO_WORKERS
        }
        const others = botOthersWorkScope(answers[bot.id]?.others)
        // A chat with no tab may have no status row to say it is in the Home.
        const chats = new Set([
          ...(bot.chatSessionId ? [chatPaneKey(bot.chatSessionId)] : []),
          ...(home.externalConversations ?? []).map((link) => link.paneKey),
          ...(answers[bot.id]?.chats ?? []).map((chat) => chat.paneKey)
        ])
        return workers.filter(
          (worker) =>
            worker.startedBy.some(
              (above) =>
                above.hostId === bot.hostId &&
                (chats.has(above.paneKey) || above.worktreeId === homeKey)
            ) &&
            worker.worktreeId !== homeKey &&
            !counted[index]?.some((workspace) => workspace.id === worker.worktreeId) &&
            reachable.has(worker.worktreeId) &&
            !others.hasWorkspace(worker.worktreeId, worker.hostId, bot.hostId) &&
            ![worker, ...worker.startedBy].some(
              ({ paneKey, dispatchId }) =>
                others.hasPane(paneKey) || (dispatchId && others.hasDispatch(dispatchId))
            )
        )
      }),
    [homes, counted, workers, ownWork, ownership, reachable]
  )
}
