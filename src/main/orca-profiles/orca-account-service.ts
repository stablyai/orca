import { agentCliPolicy } from '../../shared/updater/agent-cli-update-mode'
import type {
  AccountDeletionPreviewResult,
  DesktopAccountDeletionStartResult
} from '../../shared/orca-profiles/account-deletion'
import type {
  ConnectCurrentOrcaProfileResult,
  CreateCloudLinkedOrcaProfileArgs,
  CreateCloudLinkedOrcaProfileResult,
  OrcaProfileAuthStatus,
  RefreshCurrentOrcaProfileAuthResult,
  SelectOrcaProfileOrgResult,
  SignOutCurrentOrcaProfileArgs,
  SignOutCurrentOrcaProfileResult
} from '../../shared/orca-profiles/orca-profiles'
import { loadCloudSessionOnMiss } from './cloud-session/profile-cloud-session-owner'
import { getProfileUserDataPath } from './profile-storage-paths'
import { loadOrCreateHostInstallationId } from '../runtime/hosts/platform-probe/host-descriptor'
import type { ServerSignInMoveContext } from './orca-cloud-server-sign-in-requests'
import {
  connectCurrentOrcaProfile,
  createCloudLinkedOrcaProfile,
  getCurrentOrcaProfileAuthStatus,
  selectCurrentOrcaProfileOrg,
  signOutCurrentOrcaProfile
} from './cloud-auth/profile-cloud-service'
import {
  previewCurrentOrcaAccountDeletion,
  startCurrentOrcaAccountDeletion
} from './cloud-auth/account-deletion-service'
import { refreshCurrentOrcaProfileAuth } from './cloud-auth/profile-cloud-capability-refresh'
import { openOrcaCloudConsole, type OpenAccountBrowser } from './cloud-console/cloud-console-link'
import type {
  OrcaCloudConsoleOpenResult,
  OrcaCloudConsoleSection
} from '../../shared/orca-cloud-console'
import type { OrcaCloudAuthConfig } from './cloud-auth/profile-cloud-auth-config'
import { signInCurrentOrcaProfileWithCode } from './cloud-auth/profile-cloud-code-sign-in'
import type { OrcaCloudAuthorizationCode } from './cloud-auth/profile-cloud-pkce'
import type {
  CloudAccountTransition,
  CloudSessionCommitGuards
} from './cloud-session/profile-cloud-session-commit'

/** Side effects every account change must run, whichever caller (window or runtime RPC) made it. */
export type OrcaAccountLifecycleHooks = {
  /** After a sign-in, org change or capability refresh succeeds. */
  onAuthMutation?: () => void
  /** After `onAuthMutation`, for a completed sign-in only (never a refresh), even as the same account. */
  onSignedIn?: () => void
  /** Before sign-out touches the network, so nothing keeps running as the old account. */
  onBeforeSignOut?: () => void
  onAfterSignOut?: () => void
}

export type OrcaAccountServicePorts = {
  /** Hosts without a browser (orcad) never start the loopback flow, so they pass a refusing opener. */
  openBrowser: OpenAccountBrowser
  userDataPath?: () => string
  hooks?: OrcaAccountLifecycleHooks
  /** Links other features made under an account; while they exist, only that account may be
   * signed in. */
  accountBoundLinks?: AccountBoundLinks
}

export type AccountBoundLinks = {
  /** The profile whose links these are; an account change for any other profile is refused. */
  profileId: () => string | null
  /** Why `nextUserId` may not become the account, or null. A link with no recorded owner belongs
   * to `profileUserId`, the profile's current account. */
  refusal: (nextUserId: string, profileUserId: string | null) => string | null
  /** The accounts the links belong to and the bots that hold them, for a page that warns before a move. */
  holders?: (profileUserId: string | null) => { ownerUserIds: string[]; botNames: string[] }
  /** What the sign-in page needs to offer them to a team's admin, and what follows from a yes: until each is
   *  given to the new account, it rests. The answer is called as that sign-in is over. */
  takeOver?: {
    bots: () => { id: string; name: string }[]
    /** Whose Google accounts are connected here, as far as it can tell. */
    google: (ownerEmail: string | undefined) => Promise<'theirs' | 'some' | undefined>
    begin: (
      old: {
        accountId: string
        name: string
        orgId: string
        orgName?: string | undefined
        to: string
      },
      named: readonly string[]
    ) => Promise<(isSignedIn: boolean) => Promise<void>>
  }
}

// Orca Cloud's limits on these fields; the page names five bots at most.
const MOVE_CONTEXT_MAX_OWNERS = 8
const MOVE_CONTEXT_MAX_BOT_NAMES = 5
const MOVE_CONTEXT_MAX_BOTS = 64

/** One Orca account per host; Electron-free so desktop and orcad share it. */
export class OrcaAccountService {
  private readonly openBrowser: OpenAccountBrowser
  private readonly userDataPath: () => string
  private readonly hooks: OrcaAccountLifecycleHooks
  private readonly accountBoundLinks: AccountBoundLinks | undefined
  private readonly signOutListeners = new Set<() => void>()

  constructor(ports: OrcaAccountServicePorts) {
    this.openBrowser = ports.openBrowser
    this.userDataPath = ports.userDataPath ?? getProfileUserDataPath
    this.hooks = ports.hooks ?? {}
    this.accountBoundLinks = ports.accountBoundLinks
  }

  /** Checked against the exchanged identity right before an account is committed. */
  private readonly mayCommit = (transition: CloudAccountTransition): string | null => {
    const links = this.accountBoundLinks
    if (!links) {
      return null
    }
    if (links.profileId() !== transition.profileId) {
      return 'The Orca profile changed during sign-in. Try again.'
    }
    return links.refusal(transition.nextUserId, transition.currentUserId)
  }

  readAuthStatus(): OrcaProfileAuthStatus | Promise<OrcaProfileAuthStatus> {
    const auth = this.getAuthStatus()
    const load =
      auth.cloud && auth.persistence === 'none'
        ? loadCloudSessionOnMiss(auth.activeProfileId, this.userDataPath())
        : undefined
    return load ? load.then(() => this.getAuthStatus()) : auth
  }

  getAuthStatus(): OrcaProfileAuthStatus {
    return getCurrentOrcaProfileAuthStatus(this.userDataPath())
  }

  /** What a sign-in's approval page shows before it moves this host to another account: the
   *  account it was on, and who its bots' links belong to. */
  signInContext(): {
    previous: { userId: string; email: string } | null
    links: { ownerUserIds: string[]; botNames: string[] } | null
  } {
    const cloud = this.getAuthStatus().cloud
    const previous = cloud ? { userId: cloud.userId, email: cloud.email } : null
    const links = this.accountBoundLinks?.holders?.(previous?.userId ?? null) ?? null
    return { previous, links: links && links.ownerUserIds.length > 0 ? links : null }
  }

  /** For the sign-in page: the account this host was on, and whose its bots are. */
  async signInMove(): Promise<ServerSignInMoveContext | undefined> {
    const { previous, links } = this.signInContext()
    if (!previous && !links) {
      return undefined
    }
    const bots = this.accountBoundLinks?.takeOver?.bots() ?? []
    const machineId =
      // Every bot here would go: none the page doesn't name.
      links?.ownerUserIds.length === 1 && bots.length > 0 && bots.length <= MOVE_CONTEXT_MAX_BOTS
        ? await loadOrCreateHostInstallationId(this.userDataPath()).catch(() => null)
        : null
    const google = machineId
      ? await this.accountBoundLinks?.takeOver?.google(previous?.email)
      : undefined
    return {
      ...(previous ? { previousUserId: previous.userId, previousEmail: previous.email } : {}),
      ...(links
        ? {
            linkOwnerUserIds: links.ownerUserIds.slice(0, MOVE_CONTEXT_MAX_OWNERS),
            linkedBotNames: links.botNames.slice(0, MOVE_CONTEXT_MAX_BOT_NAMES)
          }
        : {}),
      ...(machineId
        ? {
            takeOver: {
              machineId,
              bots,
              ...(google ? { google } : {})
            }
          }
        : {})
    }
  }

  /** For one sign-in: with a yes to the bots here, they rest before its account is saved, and `over` ends that.
   *  The cloud then gives them only to somebody whose Orca acts for that team. */
  private takingOver() {
    let end: ((isSignedIn: boolean) => Promise<void>) | undefined
    let orgId: string | undefined
    const beforeCommit: CloudSessionCommitGuards['beforeCommit'] = async (
      { cloud, organizations, takeOver },
      profileId
    ) => {
      const links = this.accountBoundLinks
      // Another profile's bots may be here by now; `mayCommit` then refuses.
      const isItsProfile = links?.profileId() === profileId
      if (takeOver && takeOver.ownerId !== cloud.userId && isItsProfile) {
        const { ownerId: accountId, owner: name, botIds } = takeOver
        orgId = takeOver.orgId
        const orgName = organizations?.find((org) => org.orgId === takeOver.orgId)?.name
        const old = { accountId, name, orgId, orgName, to: cloud.userId }
        end = await links.takeOver?.begin(old, botIds)
      }
    }
    const over = async (result: ConnectCurrentOrcaProfileResult) => {
      const isSignedIn = result.status === 'connected'
      const failed = (error: unknown) =>
        console.warn('[orca-account] A hand-over of bots is not ready yet:', error)
      if (isSignedIn && orgId && this.getAuthStatus().cloud?.activeOrgId !== orgId) {
        await this.selectOrg(orgId).catch(failed)
      }
      await end?.(isSignedIn).catch(failed)
      return orgId ? { ...result, auth: this.getAuthStatus() } : result
    }
    return { guards: { mayCommit: this.mayCommit, beforeCommit }, over }
  }

  async connect(): Promise<ConnectCurrentOrcaProfileResult> {
    const { guards, over } = this.takingOver()
    const result = await connectCurrentOrcaProfile(
      this.userDataPath(),
      this.openBrowser,
      guards,
      async () => (this.signInContext().links ? await this.signInMove() : undefined)
    )
    if (result.status === 'connected') {
      this.hooks.onAuthMutation?.()
      this.hooks.onSignedIn?.()
    } else if (result.status === 'failed') {
      console.warn('[orca-account] Sign-in failed:', result.error)
    }
    return await over(result)
  }

  /** Finishes a sign-in whose browser leg ran on another device. */
  async signInWithCode(
    config: OrcaCloudAuthConfig,
    code: OrcaCloudAuthorizationCode,
    guards: Pick<
      CloudSessionCommitGuards,
      'signal' | 'requireSealedStorage' | 'expectedLinkEpoch'
    > = {}
  ): Promise<ConnectCurrentOrcaProfileResult> {
    const taking = this.takingOver()
    const result = await signInCurrentOrcaProfileWithCode(this.userDataPath(), config, code, {
      ...guards,
      ...taking.guards
    })
    if (result.status === 'connected') {
      this.hooks.onAuthMutation?.()
      this.hooks.onSignedIn?.()
    }
    return await taking.over(result)
  }

  async createCloudLinked(
    args: CreateCloudLinkedOrcaProfileArgs,
    initialize?: (profileId: string) => void | Promise<void>
  ): Promise<CreateCloudLinkedOrcaProfileResult> {
    const result = await createCloudLinkedOrcaProfile(this.userDataPath(), args, initialize)
    if (result.status === 'created') {
      this.hooks.onAuthMutation?.()
    }
    return result
  }

  openConsole(section: OrcaCloudConsoleSection): Promise<OrcaCloudConsoleOpenResult> {
    return openOrcaCloudConsole(this.userDataPath(), section, this.openBrowser)
  }

  accountDeletionPreview(): Promise<AccountDeletionPreviewResult> {
    return previewCurrentOrcaAccountDeletion(this.userDataPath())
  }

  accountDeletionStart(
    email: string,
    expectedUserId: string
  ): Promise<DesktopAccountDeletionStartResult> {
    return startCurrentOrcaAccountDeletion(this.userDataPath(), email, expectedUserId)
  }

  async refreshAuth(options?: {
    notifyUnchanged?: boolean
  }): Promise<RefreshCurrentOrcaProfileAuthResult> {
    const status = options?.notifyUnchanged === false ? this.readAuthStatus() : undefined
    const previous = status instanceof Promise ? await status : status
    const result = await refreshCurrentOrcaProfileAuth(this.userDataPath())
    const statusChanged =
      result.status === 'refreshed' ||
      (result.status === 'reconnect-required' && previous?.state !== result.auth.state) ||
      (result.status === 'failed' &&
        previous !== undefined &&
        previous.managedGate?.blocked !== result.auth.managedGate?.blocked)
    if (statusChanged && (!previous || authPolicyChanged(previous, result.auth))) {
      this.hooks.onAuthMutation?.()
    }
    return result
  }

  async selectOrg(orgId: string): Promise<SelectOrcaProfileOrgResult> {
    const result = await selectCurrentOrcaProfileOrg(this.userDataPath(), orgId)
    if (result.status === 'selected') {
      this.hooks.onAuthMutation?.()
    }
    return result
  }

  /** Every sign-out, whichever caller (window or runtime RPC) made it. */
  onSignOutStarted(listener: () => void): () => void {
    this.signOutListeners.add(listener)
    return () => {
      this.signOutListeners.delete(listener)
    }
  }

  async signOut(args?: SignOutCurrentOrcaProfileArgs): Promise<SignOutCurrentOrcaProfileResult> {
    // Checked before anything stops or a pending sign-in is dropped: both may be the new account's.
    if (args) {
      const auth = this.getAuthStatus()
      if (auth.cloud?.userId !== args.expectedUserId) {
        return { status: 'account-changed', auth }
      }
    }
    for (const listener of this.signOutListeners) {
      listener()
    }
    this.hooks.onBeforeSignOut?.()
    return signOutCurrentOrcaProfile(this.userDataPath()).finally(this.hooks.onAfterSignOut)
  }
}

function authPolicyChanged(previous: OrcaProfileAuthStatus, next: OrcaProfileAuthStatus): boolean {
  return (
    agentCliPolicy(previous) !== agentCliPolicy(next) ||
    previous.cloud?.activeOrgId !== next.cloud?.activeOrgId ||
    previous.state !== next.state ||
    previous.managedGate?.blocked !== next.managedGate?.blocked ||
    previous.managedGate?.reason !== next.managedGate?.reason ||
    JSON.stringify(previous.capabilities?.flags) !== JSON.stringify(next.capabilities?.flags) ||
    JSON.stringify(previous.capabilities?.teamPolicy) !==
      JSON.stringify(next.capabilities?.teamPolicy)
  )
}
