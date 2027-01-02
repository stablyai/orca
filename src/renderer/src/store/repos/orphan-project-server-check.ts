import { translate } from '@/i18n/i18n'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'

/** Only the server's own `repo_not_found` proves an orphan; an old or unreachable server refuses the removal. */
export async function assertProjectOrphanedOnServer(
  environmentId: string,
  repoId: string
): Promise<void> {
  try {
    await callRuntimeRpc(
      { kind: 'environment', environmentId },
      'repo.show',
      { repo: `id:${repoId}` },
      // The user's removal may wake an idle-stopped WSL host (#46567).
      { timeoutMs: 15_000, wake: true }
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'repo_not_found')) {
      return
    }
    throw new Error(
      translate(
        'sidebar.unified.orphanProject.serverCheckFailed',
        "Orca couldn't confirm with the server that this project is gone, so it wasn't removed. Check that the server is connected and its Orca is up to date, then try again."
      ),
      { cause: error }
    )
  }
  throw new Error(
    translate(
      'sidebar.unified.orphanProject.stillRegistered',
      "This project is still registered on its server, so it wasn't removed. Refresh projects to see it again."
    )
  )
}
