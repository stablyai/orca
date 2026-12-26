// Names a chat on another Orca from the host this window reaches that Orca through.
import { useMemo, useSyncExternalStore } from 'react'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { runtimeTargetForInstallation } from '@/runtime/hosts/selection/runtime-target-for-installation'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { parseOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import type { AgentMessageSender } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AppState } from '@/store/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { LabelSource } from './native-chat-agent-message-sender-label'

type FindTab = (state: AppState, sessionId: string, host: string) => Tab | undefined

/** A chat on another Orca, by the host this window reaches that Orca through. */
function originSourceSelector(
  hostId: string,
  sessionId: string,
  statuses: RuntimeStatuses,
  findTab: FindTab
): (state: AppState) => LabelSource {
  let previous: LabelSource = { host: null, worktreeId: null }
  let hostInputs: unknown[] = []
  let host: ExecutionHostId | null = null
  return (state) => {
    const inputs = [state.ownLineageInstallationId, state.removedRuntimeEnvironmentIds]
    if (inputs.some((value, index) => value !== hostInputs[index])) {
      hostInputs = inputs
      const target = runtimeTargetForInstallation(state, statuses, hostId)
      host = target && target !== 'unsure' ? executionHostIdForStructuredTarget(target) : null
    }
    const tab = host ? findTab(state, sessionId, host) : undefined
    if (host !== previous.host || tab !== previous.tab) {
      previous = {
        host,
        tab,
        ...(host ? { sessionId } : {}),
        worktreeId: tab?.worktreeId ?? null
      }
    }
    return previous
  }
}

const subscribeStatuses = (listener: () => void) =>
  appRuntimeStatusSubscriptions().subscribeStatuses(listener)
const subscribeNothing = () => () => {}
const readNoStatuses = () => null

/** The host statuses, only for a sender on another Orca: other cards do not wake on host changes. */
function useOriginHostStatuses(origin: boolean): RuntimeStatuses | null {
  return useSyncExternalStore(
    origin ? subscribeStatuses : subscribeNothing,
    origin ? readRuntimeStatuses : readNoStatuses,
    origin ? readRuntimeStatuses : readNoStatuses
  )
}

/** Names a sender's chat from its own Orca, when this window reaches it. A bot is named and pictured
 *  by its own catalog entry instead, whose lookup this host must not change. */
export function useSenderOriginSource(
  sender: AgentMessageSender | undefined,
  findTab: FindTab
): ((state: AppState) => LabelSource) | null {
  const origin = sender?.bot ? undefined : sender?.origin
  const hostId = origin?.verifiedHostId
  const sessionId = origin ? parseOrcaSessionAddress(origin.address) : null
  const statuses = useOriginHostStatuses(Boolean(hostId && sessionId))
  return useMemo(
    () =>
      hostId && sessionId && statuses
        ? originSourceSelector(hostId, sessionId, statuses, findTab)
        : null,
    [hostId, sessionId, statuses, findTab]
  )
}
