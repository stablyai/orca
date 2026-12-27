import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type {
  OrcaAccountAvatarIdentity,
  OrcaAccountAvatarLifecycle
} from '#shared/orca-profiles/orca-account-avatar-lifecycle'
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
  onAvatarLifecycle?: (event: OrcaAccountAvatarLifecycle) => void
  /** Before sign-out touches the network, so nothing keeps running as the old account. */
  onBeforeSignOut?: () => void
  onAfterSignOut?: () => void
}

export type OrcaAccountServicePorts = {
  /** Hosts without a browser (orcad) never start the loopback flow, so they pass a refusing opener. */
  openBrowser: (url: string) => Promise<void>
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
}

/** One Orca account per host; Electron-free so desktop and orcad share it. */
export class OrcaAccountService {
  private readonly openBrowser: (url: string) => Promise<void>
  private readonly userDataPath: () => string
  private readonly hooks: OrcaAccountLifecycleHooks
  private readonly accountBoundLinks: AccountBoundLinks | undefined
  private readonly signOutListeners = new Set<() => void>()
  private readonly avatarAuthorityId = createNonSecureContextUuid()
  private avatarGeneration = 0
  private readonly avatarLifecycleByAccount = new Map<string, OrcaAccountAvatarLifecycle>()
  private readonly avatarSignOutAttempts = new Map<string, Set<string>>()

  constructor(ports: OrcaAccountServicePorts) {
    this.openBrowser = ports.openBrowser
    this.userDataPath = ports.userDataPath ?? getProfileUserDataPath
    this.hooks = ports.hooks ?? {}
    this.accountBoundLinks = ports.accountBoundLinks
    const account = this.avatarIdentity(this.getAuthStatus())
    if (account) {
      const event = {
        authorityId: this.avatarAuthorityId,
        generation: ++this.avatarGeneration,
        account,
        phase: 'signed-in'
      } satisfies OrcaAccountAvatarLifecycle
      this.avatarLifecycleByAccount.set(JSON.stringify(account), event)
    }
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

  private signInGuards(
    onCommitted: () => void
  ): Pick<CloudSessionCommitGuards, 'mayCommit' | 'onCommitted'> {
    return {
      mayCommit: this.mayCommit,
      onCommitted: (transition) => {
        onCommitted()
        this.publishAvatarAccountTransition(transition)
      }
    }
  }

  private publishAvatarAccountTransition(transition: CloudAccountTransition): void {
    const auth = this.getAuthStatus()
    const incoming = this.avatarIdentity(auth)
    if (!incoming) {
      return
    }
    if (transition.currentUserId && transition.currentUserId !== transition.nextUserId) {
      const outgoing = { signInOrigin: incoming.signInOrigin, userId: transition.currentUserId }
      this.avatarSignOutAttempts.delete(this.avatarAccountKey(outgoing))
      this.publishAvatarLifecycle(outgoing, 'signed-out')
    }
    this.avatarSignOutAttempts.delete(this.avatarAccountKey(incoming))
    this.publishAvatarLifecycle(incoming, 'signed-in')
  }

  getAuthStatus(): OrcaProfileAuthStatus {
    return getCurrentOrcaProfileAuthStatus(this.userDataPath())
  }

  avatarLifecycleSnapshot(): OrcaAccountAvatarLifecycle[] {
    return [...this.avatarLifecycleByAccount.values()]
  }

  mayCommitAvatar(account: OrcaAccountAvatarIdentity): boolean {
    const auth = this.avatarIdentity(this.getAuthStatus())
    if (auth?.userId !== account.userId || auth.signInOrigin !== account.signInOrigin) {
      return false
    }
    const lifecycle = this.avatarLifecycleByAccount.get(this.avatarAccountKey(account))
    return lifecycle?.phase !== 'sign-out-started' && lifecycle?.phase !== 'signed-out'
  }

  private avatarIdentity(auth: OrcaProfileAuthStatus): OrcaAccountAvatarIdentity | null {
    return auth.cloud?.userId
      ? { signInOrigin: auth.signInOrigin ?? null, userId: auth.cloud.userId }
      : null
  }

  private avatarAccountKey(account: OrcaAccountAvatarIdentity): string {
    return JSON.stringify(account)
  }

  private publishAvatarLifecycle(
    account: OrcaAccountAvatarIdentity,
    phase: OrcaAccountAvatarLifecycle['phase']
  ): OrcaAccountAvatarLifecycle {
    const event = {
      authorityId: this.avatarAuthorityId,
      generation: ++this.avatarGeneration,
      account,
      phase
    } satisfies OrcaAccountAvatarLifecycle
    this.avatarLifecycleByAccount.set(this.avatarAccountKey(account), event)
    this.hooks.onAvatarLifecycle?.(event)
    return event
  }

  private beginAvatarSignOut(account: OrcaAccountAvatarIdentity): string {
    const key = this.avatarAccountKey(account)
    const token = createNonSecureContextUuid()
    const attempts = this.avatarSignOutAttempts.get(key) ?? new Set<string>()
    attempts.add(token)
    this.avatarSignOutAttempts.set(key, attempts)
    this.publishAvatarLifecycle(account, 'sign-out-started')
    return token
  }

  private settleAvatarSignOut(
    account: OrcaAccountAvatarIdentity,
    token: string,
    phase: 'sign-out-failed' | 'signed-out' | 'signed-in'
  ): void {
    const key = this.avatarAccountKey(account)
    const attempts = this.avatarSignOutAttempts.get(key)
    if (!attempts?.delete(token)) {
      return
    }
    if (attempts.size > 0) {
      return
    }
    this.avatarSignOutAttempts.delete(key)
    this.publishAvatarLifecycle(account, phase)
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
    let committed = false
    const result = await connectCurrentOrcaProfile(
      this.userDataPath(),
      this.openBrowser,
      this.signInGuards(() => {
        committed = true
      })
    )
    if (result.status === 'connected') {
      if (!committed) {
        const account = this.avatarIdentity(result.auth)
        if (account) {
          this.publishAvatarLifecycle(account, 'signed-in')
        }
      }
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
      'signal' | 'requireSealedStorage' | 'expectedLinkEpoch' | 'onCommitted'
    > = {}
  ): Promise<ConnectCurrentOrcaProfileResult> {
    let committed = false
    const result = await signInCurrentOrcaProfileWithCode(this.userDataPath(), config, code, {
      ...guards,
      ...this.signInGuards(() => {
        committed = true
      })
    })
    if (result.status === 'connected') {
      if (!committed) {
        const account = this.avatarIdentity(result.auth)
        if (account) {
          this.publishAvatarLifecycle(account, 'signed-in')
        }
      }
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

  accountDeletionStart(
    email: string,
    expectedUserId: string
  ): Promise<DesktopAccountDeletionStartResult> {
    return startCurrentOrcaAccountDeletion(this.userDataPath(), email, expectedUserId)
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

  async signOut(args?: SignOutCurrentOrcaProfileArgs): Promise<SignOutCurrentOrcaProfileResult> {
    // Checked before anything stops or a pending sign-in is dropped: both may be the new account's.
    const auth = this.getAuthStatus()
    if (args && auth.cloud?.userId !== args.expectedUserId) {
      return { status: 'account-changed', auth }
    }
    const account = this.avatarIdentity(auth)
    const avatarSignOut = account ? this.beginAvatarSignOut(account) : null
    for (const listener of this.signOutListeners) {
      listener()
    }
    this.hooks.onBeforeSignOut?.()
    try {
      const result = await signOutCurrentOrcaProfile(this.userDataPath())
      if (account && avatarSignOut) {
        const current = this.avatarIdentity(result.auth)
        this.settleAvatarSignOut(
          account,
          avatarSignOut,
          current?.userId === account.userId && current.signInOrigin === account.signInOrigin
            ? 'signed-in'
            : 'signed-out'
        )
      }
      return result
    } catch (error) {
      if (account && avatarSignOut) {
        this.settleAvatarSignOut(account, avatarSignOut, 'sign-out-failed')
      }
      throw error
    } finally {
      this.hooks.onAfterSignOut?.()
    }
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
