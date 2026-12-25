import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

/** Builds the cold-restore fields and admission intent sent on a deferred reattach connect. */
export function buildDeferredReattachConnectFields(args: {
  session: Pick<
    ConnectPanePtySession,
    'mergeStartupEnvWithPaneIdentity' | 'shouldDeclareHiddenAtSpawn'
  >
  coldRestoreStartup: ColdRestoreAgentResumeStartup | null
  requestedUserResume: boolean
  wslArgs: { wslPassiveRestore?: true }
  attachOnlyView: boolean
  afterMainStart: boolean
}) {
  const {
    session,
    coldRestoreStartup,
    requestedUserResume,
    wslArgs,
    attachOnlyView,
    afterMainStart
  } = args
  return {
    ...(coldRestoreStartup?.command ? { command: coldRestoreStartup.command } : {}),
    ...(coldRestoreStartup?.env
      ? { env: session.mergeStartupEnvWithPaneIdentity(coldRestoreStartup.env) }
      : {}),
    ...(coldRestoreStartup?.launchConfig ? { launchConfig: coldRestoreStartup.launchConfig } : {}),
    ...(coldRestoreStartup?.resumeProviderSession
      ? { resumeProviderSession: coldRestoreStartup.resumeProviderSession }
      : {}),
    ...(coldRestoreStartup
      ? {
          resumeOrigin: coldRestoreStartup.resumeOrigin,
          resumeSpawnIntent: requestedUserResume
            ? ('user-resume' as const)
            : ('automatic-restore' as const)
        }
      : {}),
    ...(coldRestoreStartup?.launchToken ? { launchToken: coldRestoreStartup.launchToken } : {}),
    ...(coldRestoreStartup?.agent ? { launchAgent: coldRestoreStartup.agent } : {}),
    ...(session.shouldDeclareHiddenAtSpawn() ? { initiallyHidden: true } : {}),
    ...(attachOnlyView ? { attachOnlyView: true as const } : {}),
    ...(afterMainStart ? { verifyPreHandlerExitIncarnation: true as const } : {}),
    ...wslArgs
  }
}

type ReattachPendingSerializerSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'runtimeEnvironmentId' | 'finishReattachLiveDataDeferral' | 'settlePaneSerializerAfterReplay'
  >

/** Tracks the pending pane serializer declaration across one deferred reattach attempt. */
export function declareReattachPendingSerializer(
  session: ReattachPendingSerializerSession,
  deferredReattachSessionId: string
): {
  abandon: (generation: number) => Promise<void>
  settle: (accepted: boolean, result: unknown) => Promise<void>
} {
  // Declare before connect; Electron's ordered IPC suppresses daemon seeding before reattach.
  const preSignalPromise =
    session.runtimeEnvironmentId || isRemoteRuntimePtyId(deferredReattachSessionId)
      ? Promise.resolve(null)
      : window.api.pty.declarePendingPaneSerializer(session.cacheKey).catch(() => null)

  return {
    async abandon(generation: number): Promise<void> {
      session.finishReattachLiveDataDeferral(false, generation)
      const gen = await preSignalPromise
      if (typeof gen === 'number') {
        void window.api.pty.clearPendingPaneSerializer(session.cacheKey, gen).catch(() => {})
      }
    },
    async settle(accepted: boolean, result: unknown): Promise<void> {
      const gen = await preSignalPromise
      if (typeof gen !== 'number') {
        return
      }
      if (!accepted) {
        await window.api.pty.clearPendingPaneSerializer(session.cacheKey, gen).catch(() => {})
        return
      }
      const settledPtyId =
        result && typeof result === 'object' && 'id' in result && typeof result.id === 'string'
          ? result.id
          : (session.transport.getPtyId() ?? deferredReattachSessionId)
      const hasRestorePayload =
        result &&
        typeof result === 'object' &&
        ('snapshot' in result || 'replay' in result || 'coldRestore' in result)
      await (hasRestorePayload
        ? session.settlePaneSerializerAfterReplay(settledPtyId, gen)
        : window.api.pty.settlePaneSerializer(session.cacheKey, gen))
    }
  }
}
