import { listsEveryAcpModel } from './acp-model-menu'
import {
  ACP_OPTION_WRITE_TIMEOUT_MS,
  type AcpStructuredSessionAdapterDeps
} from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStructuredTurns } from '../turns/acp-structured-turns'
import type { AcpDeferredPermissionHooks } from './acp-live-permission-mode'

/** Shared lifecycle hooks for deferred mode retries on a ready ACP child. */
export function acpDeferredPermissionHooks(
  session: Pick<
    AcpStructuredSession,
    | 'sessionId'
    | 'fence'
    | 'acquisitionGeneration'
    | 'ended'
    | 'closeRequested'
    | 'journalClosed'
    | 'connection'
    | 'options'
    | 'permissionModes'
  > & { turns: Pick<AcpStructuredTurns, 'running' | 'whenIdle'> | null },
  deps: Pick<AcpStructuredSessionAdapterDeps, 'optionWriteTimeoutMs' | 'onEvent' | 'logger'>
): AcpDeferredPermissionHooks {
  return {
    timeoutMs: deps.optionWriteTimeoutMs ?? ACP_OPTION_WRITE_TIMEOUT_MS,
    ...(session.turns ? { turns: session.turns } : {}),
    isLive: () =>
      !session.ended &&
      !session.closeRequested &&
      session.journalClosed === null &&
      !session.connection.closed &&
      !session.connection.exited,
    onApplied: () =>
      deps.onEvent?.({
        type: 'options-reported',
        sessionId: session.sessionId,
        fence: session.fence,
        acquisitionGeneration: session.acquisitionGeneration,
        reportedOptions: session.options.observedCurrent(session.permissionModes),
        ...(listsEveryAcpModel(session.options)
          ? { catalogListing: session.options.modelListing.update() }
          : {})
      }),
    onFailed: (mode, error) =>
      deps.logger?.warn('applying deferred permission mode failed', {
        scope: 'deferred-permission',
        sessionId: session.sessionId,
        mode,
        error
      })
  }
}
