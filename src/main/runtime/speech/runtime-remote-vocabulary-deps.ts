import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { RemoteWorkspaceVocabularyDeps } from '../../speech/remote-workspace-dictation-vocabulary'
import { callRuntimeEnvironment } from '../environments/requests/runtime-environment-transport-routing'

/** Upper-layer runtime RPC bridge for owning-host remote workspace vocabulary resolution. */
export const RUNTIME_REMOTE_WORKSPACE_VOCABULARY_DEPS: RemoteWorkspaceVocabularyDeps = {
  callRemoteRuntime: ({ environmentId, method, params, timeoutMs, signal }) =>
    callRuntimeEnvironment(
      getAppEnvironment().getPath('userData'),
      environmentId,
      method,
      params,
      timeoutMs,
      undefined,
      undefined,
      { observeOnly: true, background: true, signal }
    )
}
