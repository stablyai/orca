import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '#shared/worktree/id'
import { relayedPlacementRootExited } from '#shared/agent-session/lifecycle/agent-session-run-placement'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { isDeferredDaemonIdleAndEligible } from '../../../daemon/providers/lifecycle/daemon-provider-state'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import {
  hasAnyAnsweredProviderRelays,
  onProviderRelayListingChanged,
  peekAnsweredProviderRelay
} from '../../../provider-relay/provider-relay-instance-listing'
import {
  hasLaunchProviderRelayListingSettled,
  keptProviderRelay,
  keptProviderRelayAttachable,
  keptProviderRelayOutstanding,
  onLaunchProviderRelayListingSettled,
  providerRelayRunUnknown
} from '../../../provider-relay/provider-relay-launch-inventory'
import { currentPlacement } from '../../../provider-relay/provider-relay-placed-records'
import { sharedProviderRelayPartEnded } from '../../../provider-relay/provider-relay-shared-agents'
import {
  notifyWorkspaceActivityAnswered,
  recheckMissingFolderWorkspaces,
  registerActiveWorkspaceRelist,
  registerChatActivitySource,
  registerTerminalActivitySource,
  type WorkspaceActivityVerdict
} from '../../../workspaces/removal/active-workspace-liveness'
import { hasStartupJournalFiles } from '../../agent-session/records/persisted-agent-session-database-file'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { ptyInList } from '../../terminal/records/runtime-terminal-state-records'

let localTerminalInventoryAnswered = false

/** Called once a local PTY inventory census finishes, so pending projects can resolve. */
export function noteLocalTerminalInventoryAnswered(): void {
  if (!localTerminalInventoryAnswered) {
    localTerminalInventoryAnswered = true
    notifyWorkspaceActivityAnswered()
  }
}

function isRelayedRecordActive(
  record: AgentSessionRecord,
  isClosed: (sessionId: string) => boolean
): 'yes' | 'no' | 'unknown' {
  if (isClosed(record.sessionId)) {
    return 'no'
  }
  const placement = currentPlacement(record)
  if (
    placement?.kind !== 'relayed' ||
    placement.idleStopped ||
    relayedPlacementRootExited(record, placement)
  ) {
    return 'no'
  }
  const listed = keptProviderRelay(record.sessionId)
  if (
    listed &&
    (keptProviderRelayOutstanding(listed.info) ||
      keptProviderRelayAttachable(listed.info, listed.reportsOutputEnded, listed.daemonInstance)) &&
    !sharedProviderRelayPartEnded(record.sessionId, listed.info)
  ) {
    return 'yes'
  }
  const answered = peekAnsweredProviderRelay(placement.daemon.instance, placement.relayId)
  if (answered !== undefined) {
    const { info, reportsOutputEnded } = answered
    if (
      info &&
      (keptProviderRelayOutstanding(info) ||
        keptProviderRelayAttachable(info, reportsOutputEnded, placement.daemon.instance)) &&
      !sharedProviderRelayPartEnded(record.sessionId, info)
    ) {
      return 'yes'
    }
    return 'no'
  }
  if (!hasLaunchProviderRelayListingSettled() || providerRelayRunUnknown(record.sessionId)) {
    return 'unknown'
  }
  return 'no'
}

/** Connects the runtime's live terminals, chats, kept relays and project relists to the workspace liveness oracle. */
export function bindActiveWorkspaceLiveness(
  runtime: OrcaRuntimeService,
  awaitLocalPtyProviderStartup?: () => Promise<void>
): void {
  localTerminalInventoryAnswered = false
  let savedJournalFiles: boolean | null = null
  let chatStartupSettled = false
  let profileDir: string | null = null
  try {
    profileDir = getProfileUserDataPath()
  } catch {
    savedJournalFiles = false
  }
  if (profileDir) {
    void hasStartupJournalFiles(profileDir)
      .then((exists) => {
        savedJournalFiles = exists
        if (!exists) {
          notifyWorkspaceActivityAnswered()
        }
      })
      .catch(() => {
        savedJournalFiles = true
      })
  }
  void runtime.parts.chats.structuredAgentSessionLaunchContinuation.done.then(
    () => {
      chatStartupSettled = true
      notifyWorkspaceActivityAnswered()
    },
    () => {}
  )
  const isOwnerLocalLivePty = (pty: {
    connected: boolean
    connectionId: string | null
    worktreeId: string
  }): boolean => pty.connected && pty.connectionId === null && ptyInList(pty, 'host')

  registerTerminalActivitySource({
    isReady: () => localTerminalInventoryAnswered || isDeferredDaemonIdleAndEligible(),
    hasLive: (worktreeId) => {
      const ownerTerminals = runtime.parts.records.ptysVisibleTo('owner')
      for (const pty of ownerTerminals.values()) {
        if (isOwnerLocalLivePty(pty) && worktreeIdsEqual(pty.worktreeId, worktreeId)) {
          return true
        }
      }
      return false
    },
    listActiveForRepo: (repoId) => {
      const ids: string[] = []
      const ownerTerminals = runtime.parts.records.ptysVisibleTo('owner')
      for (const pty of ownerTerminals.values()) {
        if (isOwnerLocalLivePty(pty) && getRepoIdFromWorktreeId(pty.worktreeId) === repoId) {
          ids.push(pty.worktreeId)
        }
      }
      return ids
    }
  })

  const chatVerdict = (worktreeId: string): WorkspaceActivityVerdict => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      if (savedJournalFiles === false) {
        return 'no'
      }
      if (
        chatStartupSettled &&
        !runtime.parts.chats.structuredSessionStartup.inventoryUnverifiable
      ) {
        return 'no'
      }
      return 'unknown'
    }
    const { store } = host.deps
    for (const sessionId of [...host.loadedSessionIds(), ...host.startingSessionIds()]) {
      if (!host.reads.agentRunning(sessionId)) {
        continue
      }
      const location = store.getConversation(sessionId)?.location
      if (
        location?.executionHostId === LOCAL_EXECUTION_HOST_ID &&
        worktreeIdsEqual(location.workspaceId, worktreeId)
      ) {
        return 'yes'
      }
    }
    let anyUnknown = false
    for (const record of store.listRecords()) {
      if (
        record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
        !worktreeIdsEqual(record.location.workspaceId, worktreeId)
      ) {
        continue
      }
      const verdict = isRelayedRecordActive(record, store.isSessionExplicitlyClosed)
      if (verdict === 'yes') {
        return 'yes'
      }
      if (verdict === 'unknown') {
        anyUnknown = true
      }
    }
    return anyUnknown ? 'unknown' : 'no'
  }

  registerChatActivitySource({
    verdict: chatVerdict,
    listActiveForRepo: (repoId) => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return []
      }
      const { store } = host.deps
      const ids: string[] = []
      for (const sessionId of [...host.loadedSessionIds(), ...host.startingSessionIds()]) {
        if (!host.reads.agentRunning(sessionId)) {
          continue
        }
        const location = store.getConversation(sessionId)?.location
        if (
          location?.executionHostId === LOCAL_EXECUTION_HOST_ID &&
          getRepoIdFromWorktreeId(location.workspaceId) === repoId
        ) {
          ids.push(location.workspaceId)
        }
      }
      if (!hasAnyAnsweredProviderRelays()) {
        return ids
      }
      for (const record of store.listRecords()) {
        if (
          record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
          getRepoIdFromWorktreeId(record.location.workspaceId) !== repoId
        ) {
          continue
        }
        if (isRelayedRecordActive(record, store.isSessionExplicitlyClosed) === 'yes') {
          ids.push(record.location.workspaceId)
        }
      }
      return ids
    }
  })

  registerActiveWorkspaceRelist((repoId) => {
    runtime.parts.catalog.invalidateResolvedWorktreeCache()
    runtime.parts.events.workspaceChanges.notifyWorktreesChanged(repoId)
  })

  let stopRecordsWatch: (() => void) | null = null
  const watchHost = (): void => {
    stopRecordsWatch?.()
    stopRecordsWatch = null
    const host = getStructuredAgentSessionHost()
    if (host) {
      stopRecordsWatch = host.deps.store.onRecordsChanged(() => {
        recheckMissingFolderWorkspaces()
      })
      notifyWorkspaceActivityAnswered()
    }
  }
  watchHost()
  onStructuredAgentSessionHostChanged(watchHost)
  onLaunchProviderRelayListingSettled(() => {
    notifyWorkspaceActivityAnswered()
    recheckMissingFolderWorkspaces()
  })
  onProviderRelayListingChanged(() => {
    notifyWorkspaceActivityAnswered()
    recheckMissingFolderWorkspaces()
  })
  runtime.parts.records.watchPtyChanges(() => {
    recheckMissingFolderWorkspaces()
  })
  if (awaitLocalPtyProviderStartup) {
    void awaitLocalPtyProviderStartup().then(
      () => {
        if (isDeferredDaemonIdleAndEligible()) {
          notifyWorkspaceActivityAnswered()
        }
      },
      () => {}
    )
  }
}
