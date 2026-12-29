import { agentCliPolicy } from '../../shared/updater/agent-cli-update-mode'
import { withTimeoutResult } from '#shared/concurrency/promise-timeout-fallback'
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
import { accountSessionGeneration } from './cloud-session/profile-cloud-session-owner'
import type { OrcaAccountAvatarSession } from './orca-account-avatar'
import { getProfileUserDataPath } from './profile-storage-paths'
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
import { openOrcaCloudConsole } from './cloud-console/cloud-console-link'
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
  /** After local unlink, before waiting on the departing session's remote cleanup. */
  onAfterSignOut?: () => void
}

export type OrcaAccountServicePorts = {
  /** Hosts without a browser (orcad) never start the loopback flow, so they pass a refusing opener. */
  openBrowser: (url: string) => Promise<void>
  userDataPath?: () => string
  hooks?: OrcaAccountLifecycleHooks
  isShuttingDown?: () => boolean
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
}

/** One Orca account per host; Electron-free so desktop and orcad share it. */
export class OrcaAccountService {
  private readonly openBrowser: (url: string) => Promise<void>
  private readonly userDataPath: () => string
  private readonly hooks: OrcaAccountLifecycleHooks
  private readonly isShuttingDown: () => boolean
  private readonly accountBoundLinks: AccountBoundLinks | undefined
  private readonly signOutListeners = new Set<() => void>()
  private readonly pendingSignOuts = new Set<Promise<SignOutCurrentOrcaProfileResult>>()
  private readonly deletionRequests = new Set<Promise<DesktopAccountDeletionStartResult>>()
  private deletionSignOut: { profileId: string; userId: string; generation: number } | null = null

  constructor(ports: OrcaAccountServicePorts) {
    this.openBrowser = ports.openBrowser
    this.userDataPath = ports.userDataPath ?? getProfileUserDataPath
    this.hooks = ports.hooks ?? {}
    this.isShuttingDown = ports.isShuttingDown ?? (() => false)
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

  getAuthStatus(): OrcaProfileAuthStatus {
    return getCurrentOrcaProfileAuthStatus(this.userDataPath())
  }

  avatarWriteSession(): OrcaAccountAvatarSession | null {
    const auth = this.getAuthStatus()
    if (auth.state !== 'connected' || !auth.cloud?.userId) {
      return null
    }
    if (this.accountBoundLinks && this.accountBoundLinks.profileId() !== auth.activeProfileId) {
      return null
    }
    return {
      userId: auth.cloud.userId,
      signInOrigin: auth.signInOrigin,
      profileId: auth.activeProfileId,
      generation: accountSessionGeneration(auth.activeProfileId, this.userDataPath())
    }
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

  async connect(): Promise<ConnectCurrentOrcaProfileResult> {
    const result = await connectCurrentOrcaProfile(
      this.userDataPath(),
      this.openBrowser,
      this.mayCommit
    )
    if (result.status === 'connected') {
      this.hooks.onAuthMutation?.()
      this.hooks.onSignedIn?.()
    } else if (result.status === 'failed') {
      console.warn('[orca-account] Sign-in failed:', result.error)
    }
    return result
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
    const result = await signInCurrentOrcaProfileWithCode(this.userDataPath(), config, code, {
      ...guards,
      mayCommit: this.mayCommit
    })
    if (result.status === 'connected') {
      this.hooks.onAuthMutation?.()
      this.hooks.onSignedIn?.()
    }
    return result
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

  async accountDeletionStart(
    email: string,
    expectedUserId: string
  ): Promise<DesktopAccountDeletionStartResult> {
    if (this.isShuttingDown()) {
      return { status: 'failed', error: 'shutting_down' }
    }
    const auth = this.getAuthStatus()
    const profileId = auth.activeProfileId
    if (
      auth.cloud?.userId !== expectedUserId ||
      (this.accountBoundLinks && this.accountBoundLinks.profileId() !== profileId)
    ) {
      return { status: 'failed', error: 'reconnect_required', errorCode: 'reconnect_required' }
    }
    const path = this.userDataPath()
    const generation = accountSessionGeneration(profileId, path)
    const request = startCurrentOrcaAccountDeletion(path, email, expectedUserId)
    this.deletionRequests.add(request)
    try {
      const result = await request
      if (
        (result.status === 'deleting' || result.status === 'started_with_problem') &&
        accountSessionGeneration(profileId, path) === generation
      ) {
        this.deletionSignOut = { profileId, userId: result.userId, generation }
      }
      return result
    } finally {
      this.deletionRequests.delete(request)
    }
  }

  // A closing window can lose the deletion reply or the warning's dismiss handler.
  async finishAccountDeletionOnQuit(timeoutMs: number): Promise<void> {
    if (!this.isShuttingDown()) {
      return
    }
    if (this.deletionRequests.size) {
      await withTimeoutResult(Promise.allSettled(this.deletionRequests), timeoutMs)
    }
    const pending = this.deletionSignOut
    if (pending) {
      void this.startSignOut({ expectedUserId: pending.userId }).catch((error) => {
        console.error('[orca-account] Could not sign out after deletion at quit', error)
      })
    }
  }

  async refreshAuth(options?: {
    notifyUnchanged?: boolean
  }): Promise<RefreshCurrentOrcaProfileAuthResult> {
    const previous = options?.notifyUnchanged === false ? this.getAuthStatus() : undefined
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

  async settleSignOuts(): Promise<void> {
    await Promise.allSettled(this.pendingSignOuts)
  }

  async signOut(args?: SignOutCurrentOrcaProfileArgs): Promise<SignOutCurrentOrcaProfileResult> {
    if (this.isShuttingDown()) {
      throw new Error('Orca is shutting down. Retry sign-out after restarting Orca.')
    }
    return this.startSignOut(args)
  }

  private async startSignOut(
    args?: SignOutCurrentOrcaProfileArgs
  ): Promise<SignOutCurrentOrcaProfileResult> {
    // The destination profile may already be on disk while the old window is still open.
    if (args || this.accountBoundLinks) {
      const auth = this.getAuthStatus()
      const deletion = this.deletionSignOut
      if (
        (this.accountBoundLinks && this.accountBoundLinks.profileId() !== auth.activeProfileId) ||
        (args && auth.cloud?.userId !== args.expectedUserId) ||
        (deletion &&
          args?.expectedUserId === deletion.userId &&
          (auth.activeProfileId !== deletion.profileId ||
            accountSessionGeneration(deletion.profileId, this.userDataPath()) !==
              deletion.generation))
      ) {
        return { status: 'account-changed', auth }
      }
    }
    for (const listener of this.signOutListeners) {
      listener()
    }
    this.hooks.onBeforeSignOut?.()
    let pending: Promise<SignOutCurrentOrcaProfileResult>
    try {
      // Local unlink runs synchronously. Only the captured session's remote cleanup remains.
      pending = signOutCurrentOrcaProfile(this.userDataPath())
      this.deletionSignOut = null
      this.pendingSignOuts.add(pending)
      const remove = (): boolean => this.pendingSignOuts.delete(pending)
      void pending.then(remove, remove)
    } finally {
      this.hooks.onAfterSignOut?.()
    }
    return pending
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
