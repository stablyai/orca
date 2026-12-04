import type { LinearApiKeyDialogHost } from '@/components/integrations/task-trackers/linear-api-key-dialog'
import type { LinearConnectResult } from '@/runtime/linear/runtime-linear-client'
import type { LinearConnectionStatus } from '../../../../../shared/linear/workspace-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProviderHostScope } from '../../provider-accounts/provider-account-scope'

/** What the Linear card shows and changes, whichever host owns it. */
export type LinearCardConnection = {
  /** Changes with the owning host; the open dialog and test results belong to one host. */
  hostKey: string
  status: LinearConnectionStatus
  checking: boolean
  connected: boolean
  scope: ProviderHostScope
  followsHostPicker: boolean
  /** The owning host gave no answer; shown with a retry in place of the account. */
  unreachableNote: string | null
  /** Why access cannot be added or removed here; the account is still shown. */
  writeBlockedNote: string | null
  recheck: () => void
  /** A re-check is already out. Set only by a host read once, which offers Re-check beside its access too. */
  rechecking?: boolean
  test: (workspaceId: string) => Promise<Pick<LinearConnectResult, 'ok'> & { error?: string }>
  disconnect: (workspaceId: string) => Promise<void>
  /** Set when the key goes to an explicitly picked host rather than the default one. */
  dialogHost?: LinearApiKeyDialogHost
}

export function isSameHost(a: RuntimeClientTarget, b: RuntimeClientTarget): boolean {
  return a.kind === 'environment'
    ? b.kind === 'environment' && a.environmentId === b.environmentId
    : b.kind === 'local'
}

/** The status after a host confirmed access for `added`: its workspace joins the list and becomes active. */
export function linearStatusWithAccess(
  previous: LinearConnectionStatus,
  added: Extract<LinearConnectResult, { ok: true }>
): LinearConnectionStatus {
  const { viewer, workspace } = added
  if (!workspace) {
    return { ...previous, connected: true, viewer }
  }
  return {
    ...previous,
    connected: true,
    viewer,
    workspaces: [
      ...(previous.workspaces ?? []).filter((item) => item.id !== workspace.id),
      workspace
    ],
    selectedWorkspaceId: workspace.id,
    activeWorkspaceId: workspace.id
  }
}
