import type { LinearConnectResult } from '../../../../../shared/rpc-contract/linear/linear-rpc-results'
import type { LinearConnectionChoice } from '#shared/linear/connection-choice'
import type { LinearApiKeyDialogHost } from './linear-api-key-dialog'
import type { LinearConnectionStatus } from '../../../../../shared/linear/workspace-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { linearWorkspacesWith } from '@/store/slices/linear/linear-cache'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import type { HostSettingsReply } from '../../settings/host-scope/use-host-setting'
import {
  hostAcceptsIntegrationWrite,
  type HostOwnedIntegration
} from '../../../../../shared/settings/host-owned-integrations'

// Stands in for the picked host while the default host owns the card: nothing is read for it.
export const NO_PICKED_HOST: SettingsHostScope = { target: { kind: 'local' }, available: false }

// Stable selectors let cards share the same settings read.
const READ_INTEGRATION_WRITES: Record<
  HostOwnedIntegration,
  (settings: HostSettingsReply) => boolean
> = {
  linear: (settings) => hostAcceptsIntegrationWrite(settings, 'linear'),
  jira: (settings) => hostAcceptsIntegrationWrite(settings, 'jira'),
  bitbucket: (settings) => hostAcceptsIntegrationWrite(settings, 'bitbucket')
}
const NO_WRITE_GATE = (): boolean => true

export function integrationWriteCapability(integration?: HostOwnedIntegration) {
  return integration ? READ_INTEGRATION_WRITES[integration] : NO_WRITE_GATE
}

/** What an integration card shows and changes, whichever host owns it. */
export type IntegrationCardConnection<
  Status,
  TestId = string,
  DisconnectId = string,
  DialogHost = undefined
> = {
  hostLabel?: string
  /** Changes with the owning host; the open dialog and test results belong to one host. */
  hostKey: string
  status: Status
  checking: boolean
  connected: boolean
  /** The owning host gave no answer; shown with a retry in place of the account. */
  unreachableNote: string | null
  /** False when a retry cannot reach anything, such as a server that is no longer saved. */
  canRecheck?: boolean
  /** Why access cannot be added or removed here; the account is still shown. */
  writeBlockedNote: string | null
  recheck: () => void
  /** A re-check is already out. */
  rechecking?: boolean
  test: (id: TestId) => Promise<{ ok: boolean; error?: string }>
  disconnect: (id: DisconnectId) => Promise<void>
  /** Set when credentials go to an explicitly picked host rather than the default one. */
  dialogHost?: DialogHost
}

export type LinearCardConnection = IntegrationCardConnection<
  LinearConnectionStatus,
  string,
  string,
  LinearApiKeyDialogHost
> & {
  /** False while the status is a stand-in, so nothing is said about what the host supports. */
  statusKnown: boolean
  choose: (choice: LinearConnectionChoice) => Promise<LinearConnectionStatus>
  connectViaClaude: () => Promise<{ ok: boolean; error?: string }>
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
    workspaces: linearWorkspacesWith(previous.workspaces, workspace),
    selectedWorkspaceId: workspace.id,
    activeWorkspaceId: workspace.id,
    ...(workspace.viaClaude ? { connectionChoice: 'claude' } : {})
  }
}
