import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  StartPageHostUpdate,
  StartPageHostUpdateNeed
} from '@/lib/workspace/creation/start-page-host-update'
import { readHostStructuredAgents } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useRemoteServerUpdates } from '@/runtime/hosts/updates/use-remote-server-updates'
import { captureRuntimeEnvironmentMachine } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { appStoreActions } from '@/store/actions'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveStructuredNativeChatSupport } from '#shared/agent-launch/choices/structured-native-chat-launch-route'
import { isAgentSessionHandleProvider } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { runtimeCompatibility } from '#shared/execution-host/runtime-execution-host-health'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdatePhase } from '#shared/remote-runtime/host-updates/remote-server-update-entry'
import { isRemoteServerCurrentButOlderThanClient } from '#shared/remote-runtime/host-updates/remote-server-version-skew'

const RUNNING: ReadonlySet<RemoteServerUpdatePhase> = new Set([
  'queued',
  'checking-update',
  'downloading',
  'downloaded',
  'restarting'
])

/** The host is too old to talk to; when this app is the old one, updating the host cannot help. */
function refusesAsTooOld(entry: RuntimeEnvironmentStatus | undefined): boolean {
  const snapshot = entry?.snapshot
  if (snapshot?.retired) {
    return false
  }
  const verdict = runtimeCompatibility(lastVerifiedRuntimeStatus(entry))
  if (verdict?.kind === 'blocked') {
    return verdict.reason !== 'client-too-old'
  }
  return snapshot?.verification === 'blocked' && snapshot.blockedReason === 'incompatible'
}

/** A chat was asked for, and only the age of the host's Orca turns it into a terminal. */
function tooOldForChat({
  agent,
  wantsChat,
  hostId,
  hostCapabilities
}: Pick<StartPageHostUpdateArgs, 'agent' | 'wantsChat' | 'hostId' | 'hostCapabilities'>): boolean {
  if (!agent || !hostId || !wantsChat) {
    return false
  }
  // An agent this app has no chat for either would not gain one from an update.
  const hasChats =
    isAgentSessionHandleProvider(agent) ||
    readHostStructuredAgents(LOCAL_EXECUTION_HOST_ID, readRuntimeStatuses())?.some(
      (row) => row.agent === agent
    ) === true
  const support = resolveStructuredNativeChatSupport({
    agent,
    executionHostId: hostId,
    hostCapabilities: hostCapabilities ?? null,
    hostStructuredAgents: [agent]
  })
  return hasChats && !support.supported && support.blocker === 'runtime-capability'
}

type StartPageHostUpdateArgs = {
  enabled: boolean
  hostId: string | null | undefined
  agent: TuiAgent | null
  wantsChat: boolean
  hostCapabilities: readonly string[] | null | undefined
}

/** Says when the picked machine's Orca is too old for what the page would start, and updates it. */
export function useStartPageHostUpdate(args: StartPageHostUpdateArgs): StartPageHostUpdate | null {
  const { enabled, hostId } = args
  const host = enabled && hostId ? parseExecutionHostId(hostId) : null
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const hostName = useAppStoreKey(
    'runtimeEnvironments',
    (environments) => environments.find(({ id }) => id === environmentId)?.name
  )
  const refuses = useRuntimeHostStatusViewSelector(environmentId, refusesAsTooOld)
  const known = useRemoteServerUpdates().get(environmentId ?? '') ?? null
  // Nothing starts here until the update is in, so one that waits is shown as one to retry.
  const entry = known?.phase === 'waiting' ? { ...known, phase: 'failed' as const } : known
  const checkingAll = useAppStoreKey('remoteServerUpdatesChecking')
  const updatingAny = useAppStoreKey('remoteServerUpdatesRunning')
  // The host drops off while it restarts, so what it needed no longer shows from its status.
  const [startedOn, setStartedOn] = useState<string | null>(null)
  const [pendingOn, setPendingOn] = useState<string | null>(null)
  const [checkedFor, setCheckedFor] = useState<string | null>(null)
  const need: StartPageHostUpdateNeed | null =
    environmentId === null ? null : refuses ? 'start' : tooOldForChat(args) ? 'chat' : null

  // A host found offline earlier has answered since, or nothing would be known to be too old.
  const unanswered = entry === null || entry.phase === 'offline'
  const unchecked = need !== null && unanswered && checkedFor !== environmentId
  useEffect(() => {
    // A check is refused while any server updates.
    if (unchecked && !updatingAny) {
      const settle = (): void => setCheckedFor(environmentId)
      void appStoreActions.refreshRemoteServerUpdates().then(settle, settle)
    }
  }, [unchecked, updatingAny, environmentId])

  const updateAnyway = entry?.updateAnyway !== undefined
  const failed = entry?.phase === 'failed'
  const onUpdate = useCallback(async () => {
    if (!environmentId) {
      return
    }
    setStartedOn(environmentId)
    setPendingOn(environmentId)
    await runHostUpdate(environmentId, hostName, failed, updateAnyway)
    setPendingOn((current) => (current === environmentId ? null : current))
  }, [environmentId, hostName, failed, updateAnyway])

  if (environmentId === null || hostName === undefined) {
    return null
  }
  const running = pendingOn === environmentId || (entry !== null && RUNNING.has(entry.phase))
  const showsOwnRun = startedOn === environmentId && (running || entry?.phase === 'failed')
  // Already on the newest version it can have: another one would not change the answer.
  const nothingNewer =
    entry?.phase === 'updated' ||
    (entry?.phase === 'current' && !isRemoteServerCurrentButOlderThanClient(entry))
  if (!showsOwnRun && (need === null || (need !== 'start' && nothingNewer))) {
    return null
  }
  return {
    hostName,
    need,
    entry,
    // A check in flight is replacing the target, and an update pressed meanwhile would not start.
    checking: !running && (checkingAll || unchecked || entry?.phase === 'checking'),
    running,
    onUpdate: () => void onUpdate()
  }
}

async function runHostUpdate(
  environmentId: string,
  hostName: string | undefined,
  failed: boolean,
  updateAnyway: boolean
): Promise<void> {
  try {
    if (failed) {
      // A server that restarted since its check refuses every retry pinned to that check.
      const machine = captureRuntimeEnvironmentMachine(environmentId)
      await appStoreActions.refreshRemoteServerUpdates().catch(() => undefined)
      if (!machine.isProven()) {
        return
      }
    }
    await appStoreActions.startRemoteServerUpdates(
      [environmentId],
      undefined,
      updateAnyway ? { updateAnyway: true } : undefined
    )
  } catch {
    toast.error(
      translate('startPage.hostUpdate.failed', "Couldn't update Orca on {{host}}", {
        host: hostName
      })
    )
  }
}
