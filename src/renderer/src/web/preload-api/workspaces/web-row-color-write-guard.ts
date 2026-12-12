import { WORKSPACE_ROW_COLOR_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { translate } from '@/i18n/i18n'
import { getRemoteRuntimeStatus } from '../../runtime/client/web-runtime-calls'
import {
  assertActiveEnvironment,
  requireActiveEnvironment
} from '../../runtime/client/web-runtime-session'

/** Older runtimes strip `rowColor` from worktree.set and still answer ok, so refuse first. */
export async function assertRowColorWriteSupported(): Promise<void> {
  const environmentId = requireActiveEnvironment().id
  const status = await getRemoteRuntimeStatus()
  assertActiveEnvironment(environmentId)
  if (!status.capabilities?.includes(WORKSPACE_ROW_COLOR_RUNTIME_CAPABILITY)) {
    throw new Error(
      translate(
        'store.slices.worktrees.metadata.worktree.meta.persist.rowColor',
        'Update the remote runtime to set row colors'
      )
    )
  }
}
