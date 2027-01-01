import { isRuntimeServerTooOld } from '#shared/execution-host/runtime-execution-host-health'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  describeRuntimeCompatBlock,
  evaluateRuntimeStatusCompat
} from '#shared/remote-runtime/protocol/protocol-compat'
import type { RuntimeRpcFailure } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getRuntimeEnvironmentStatusSnapshot } from '../connections/runtime-environment-request-connections'

const STARTS_A_WORKER = new Set([
  'orchestration.workerStart',
  'orchestration.federationAttachStart'
])

/** What a server that is too old still gets: its update, and what stops, closes or removes work. */
const ALLOWED = new Set([
  'status.get',
  'terminal.list',
  'terminal.stop',
  'terminal.sleep',
  'terminal.close',
  'terminal.closeTab',
  'agentSession.sleepWorkspace',
  // Removing a workspace first asks what else is there.
  'worktree.show',
  'worktree.list',
  'worktree.lineageList',
  'worktree.rm',
  'worktree.releaseBotHome',
  // Uninstall turns the server's agent hooks off.
  'settings.update',
  'files.delete',
  'skills.cancelInstall',
  'skills.cancelUpload',
  'clipboard.abortImageUpload',
  'browser.releaseDownloadCopy'
])

function isAllowed(method: string): boolean {
  return (
    ALLOWED.has(method) ||
    method.startsWith('updater.') ||
    // Workers already there report, are answered and are stopped as before.
    (method.startsWith('orchestration.') && !STARTS_A_WORKER.has(method))
  )
}

/** From the last status, so it costs no request. An unreachable server is let through: it may have been updated. */
export async function refuseTooOldServer(
  userDataPath: string,
  environmentId: string,
  method: string
): Promise<RuntimeRpcFailure | null> {
  const snapshot = getRuntimeEnvironmentStatusSnapshot(environmentId)
  const status = snapshot?.status
  if (
    !status ||
    snapshot.verification !== 'verified' ||
    isAllowed(method) ||
    !isRuntimeServerTooOld({ status, checkedAt: snapshot.checkedAt, snapshot })
  ) {
    return null
  }
  const environment = await resolveEnvironment(userDataPath, environmentId)
  if (snapshot.pairingRevision !== (environment.pairingRevision ?? environment.createdAt)) {
    // Paired again since that status: the server may be a new one.
    return null
  }
  return {
    id: method,
    ok: false,
    error: {
      // The window's own check uses this code too.
      code: 'runtime_compat_block',
      message: describeRuntimeCompatBlock(evaluateRuntimeStatusCompat(status), environment.name)
    },
    _meta: { runtimeId: environment.runtimeId }
  }
}
