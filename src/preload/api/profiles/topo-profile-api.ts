import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartArgs,
  AccountDeletionStartResult
} from '../../../shared/topo-profiles/account-deletion'
import type {
  TopoCloudSignInProgress,
  ConnectCurrentTopoProfileResult,
  CreateCloudLinkedTopoProfileArgs,
  CreateCloudLinkedTopoProfileResult,
  CreateLocalTopoProfileArgs,
  CreateLocalTopoProfileResult,
  FindTopoProfileProjectsByPathArgs,
  FindTopoProfileProjectsByPathResult,
  TopoProfileAuthStatus,
  TopoProfileListResult,
  RefreshCurrentTopoProfileAuthResult,
  SelectTopoProfileOrgArgs,
  SelectTopoProfileOrgResult,
  SignOutCurrentTopoProfileResult,
  SwitchTopoProfileArgs,
  SwitchTopoProfileResult,
  TransferTopoProfileProjectArgs,
  TransferTopoProfileProjectResult
} from '../../../shared/topo-profiles/topo-profiles'
import type {
  TopoProfileOrgInviteRevokeArgs,
  TopoProfileOrgMemberChangeRoleArgs,
  TopoProfileOrgMemberInviteArgs,
  TopoProfileOrgMemberMutationResult,
  TopoProfileOrgMemberRemoveArgs,
  TopoProfileOrgMembersListArgs,
  TopoProfileOrgMembersListResult
} from '../../../shared/topo-profiles/topo-profile-org-members'
import type {
  TopoCloudConsoleOpenArgs,
  TopoCloudConsoleOpenResult
} from '../../../shared/topo-cloud-console'

export type TopoProfileApi = {
  /** True when main detected an OS managed policy at birth, before async authStatus resolves. */
  initialManagedDevice?: boolean
  list: () => Promise<TopoProfileListResult>
  authStatus: () => Promise<TopoProfileAuthStatus>
  /** Fires when main changed the stored auth status on its own (e.g. a revoked session). */
  onAuthStatusChanged: (callback: () => void) => () => void
  createLocal: (args?: CreateLocalTopoProfileArgs) => Promise<CreateLocalTopoProfileResult>
  createCloudLinked: (
    args?: CreateCloudLinkedTopoProfileArgs
  ) => Promise<CreateCloudLinkedTopoProfileResult>
  switchProfile: (args: SwitchTopoProfileArgs) => Promise<SwitchTopoProfileResult>
  transferProject: (
    args: TransferTopoProfileProjectArgs
  ) => Promise<TransferTopoProfileProjectResult>
  findProjectProfiles: (
    args: FindTopoProfileProjectsByPathArgs
  ) => Promise<FindTopoProfileProjectsByPathResult>
  connectCurrent: () => Promise<ConnectCurrentTopoProfileResult>
  signInProgress: () => Promise<TopoCloudSignInProgress | null>
  onSignInProgressChanged: (
    callback: (progress: TopoCloudSignInProgress | null) => void
  ) => () => void
  cancelSignIn: () => Promise<void>
  refreshAuth: () => Promise<RefreshCurrentTopoProfileAuthResult>
  signOutCurrent: () => Promise<SignOutCurrentTopoProfileResult>
  selectOrg: (args: SelectTopoProfileOrgArgs) => Promise<SelectTopoProfileOrgResult>
  orgMembersList: (args: TopoProfileOrgMembersListArgs) => Promise<TopoProfileOrgMembersListResult>
  orgMemberInvite: (
    args: TopoProfileOrgMemberInviteArgs
  ) => Promise<TopoProfileOrgMemberMutationResult>
  orgInviteRevoke: (
    args: TopoProfileOrgInviteRevokeArgs
  ) => Promise<TopoProfileOrgMemberMutationResult>
  orgMemberChangeRole: (
    args: TopoProfileOrgMemberChangeRoleArgs
  ) => Promise<TopoProfileOrgMemberMutationResult>
  orgMemberRemove: (
    args: TopoProfileOrgMemberRemoveArgs
  ) => Promise<TopoProfileOrgMemberMutationResult>
  /** Opens a web console page in the system browser, signed in when auth issues a ticket. */
  openCloudConsole: (args: TopoCloudConsoleOpenArgs) => Promise<TopoCloudConsoleOpenResult>
  accountDeletionPreview: () => Promise<AccountDeletionPreviewResult>
  accountDeletionStart: (args: AccountDeletionStartArgs) => Promise<AccountDeletionStartResult>
}
