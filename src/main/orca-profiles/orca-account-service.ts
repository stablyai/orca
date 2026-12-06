import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../shared/orca-profiles/account-deletion'
import type {
  ConnectCurrentOrcaProfileResult,
  CreateCloudLinkedOrcaProfileArgs,
  CreateCloudLinkedOrcaProfileResult,
  OrcaProfileAuthStatus,
  RefreshCurrentOrcaProfileAuthResult,
  SelectOrcaProfileOrgResult,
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
import { englishTranslate } from '../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../runtime/construction/runtime-desktop-surface'

/** Side effects every account change must run, whichever caller (window or runtime RPC) made it. */
export type OrcaAccountLifecycleHooks = {
  /** Before leaving an account (sign-out or switch to another), while its identity is known. */
  onBeforeAccountLeave?: (leaving: { userId: string; email?: string }) => void | Promise<void>
  /** After a sign-in, org change or capability refresh succeeds. */
  onAuthMutation?: () => void
  /** After `onAuthMutation`, for a completed sign-in only (never a refresh), even as the same account. */
  onSignedIn?: () => void
  /** Before sign-out touches the network (and before an account switch commits), synchronously stopping the old account. */
  onBeforeSignOut?: () => void
  onAfterSignOut?: () => void
}

export type OrcaAccountServicePorts = {
  /** Hosts without a browser (orcad) never start the loopback flow, so they pass a refusing opener. */
  openBrowser: (url: string) => Promise<void>
  userDataPath?: () => string
  hooks?: OrcaAccountLifecycleHooks
  /** Active profile id; a sign-in whose profile changed mid-flow is refused. */
  activeProfileId?: () => string | null
}

/** One Orca account per host; Electron-free so desktop and orcad share it. */
export class OrcaAccountService {
  private readonly openBrowser: (url: string) => Promise<void>
  private readonly userDataPath: () => string
  private readonly hooks: OrcaAccountLifecycleHooks
  private readonly activeProfileId: (() => string | null) | undefined
  private readonly signOutListeners = new Set<() => void>()

  constructor(ports: OrcaAccountServicePorts) {
    this.openBrowser = ports.openBrowser
    this.userDataPath = ports.userDataPath ?? getProfileUserDataPath
    this.hooks = ports.hooks ?? {}
    this.activeProfileId = ports.activeProfileId
  }

  /** Checked against the exchanged identity right before an account is committed. */
  private readonly mayCommit = (transition: CloudAccountTransition): string | null => {
    if (this.activeProfileId && this.activeProfileId() !== transition.profileId) {
      return 'The Orca profile changed during sign-in. Try again.'
    }
    return null
  }

  getAuthStatus(): OrcaProfileAuthStatus {
    return getCurrentOrcaProfileAuthStatus(this.userDataPath())
  }

  /** What a sign-in's approval page shows before it moves this host to another account. */
  signInContext(): {
    previous: { userId: string; email: string } | null
  } {
    const cloud = this.getAuthStatus().cloud
    const previous = cloud ? { userId: cloud.userId, email: cloud.email } : null
    return { previous }
  }

  // Ordering invariant: no B connector client may start until A's connectors are stopped and stamped.
  private async runSignIn(
    run: (
      guards: Pick<CloudSessionCommitGuards, 'mayCommit' | 'beforeCommit'>
    ) => Promise<ConnectCurrentOrcaProfileResult>
  ): Promise<ConnectCurrentOrcaProfileResult> {
    let leftPreviousAccount = false
    let result: ConnectCurrentOrcaProfileResult | undefined
    try {
      result = await run({
        mayCommit: this.mayCommit,
        beforeCommit: async (transition) => {
          if (!transition.currentUserId || transition.currentUserId === transition.nextUserId) {
            return
          }
          // Stop A's connectors first (fencing any new client), then stamp A's links while A is still committed.
          leftPreviousAccount = true
          this.hooks.onBeforeSignOut?.()
          try {
            await this.hooks.onBeforeAccountLeave?.({
              userId: transition.currentUserId,
              ...(transition.currentEmail ? { email: transition.currentEmail } : {})
            })
          } catch (error) {
            console.warn(
              '[orca-account] could not save connector owners before switching accounts',
              error
            )
            const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
            throw new Error(
              translate(
                'bots.connectors.switchSaveFailed',
                "Couldn't save which account owns your agents' connectors, so the switch was stopped. Try again."
              )
            )
          }
        }
      })
      return result
    } finally {
      if (leftPreviousAccount) {
        this.hooks.onAfterSignOut?.()
      }
      if (result?.status === 'connected') {
        this.hooks.onAuthMutation?.()
        this.hooks.onSignedIn?.()
      } else if (leftPreviousAccount) {
        // Restart A's phone relay alongside A's connector when B never committed.
        this.hooks.onAuthMutation?.()
      }
    }
  }

  connect(): Promise<ConnectCurrentOrcaProfileResult> {
    return this.runSignIn((guards) =>
      connectCurrentOrcaProfile(this.userDataPath(), this.openBrowser, guards)
    )
  }

  /** Finishes a sign-in whose browser leg ran on another device. */
  signInWithCode(
    config: OrcaCloudAuthConfig,
    code: OrcaCloudAuthorizationCode,
    guards: Pick<
      CloudSessionCommitGuards,
      'signal' | 'requireSealedStorage' | 'expectedLinkEpoch'
    > = {}
  ): Promise<ConnectCurrentOrcaProfileResult> {
    return this.runSignIn((commitGuards) =>
      signInCurrentOrcaProfileWithCode(this.userDataPath(), config, code, {
        ...guards,
        ...commitGuards
      })
    )
  }

  /** `onCreated` runs before the account hooks, for per-profile setup the caller owns. */
  async createCloudLinked(
    args: CreateCloudLinkedOrcaProfileArgs,
    onCreated?: (profileId: string) => void
  ): Promise<CreateCloudLinkedOrcaProfileResult> {
    const result = await createCloudLinkedOrcaProfile(this.userDataPath(), args)
    if (result.status === 'created') {
      onCreated?.(result.profile.id)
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

  accountDeletionStart(email: string, expectedUserId: string): Promise<AccountDeletionStartResult> {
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

  async signOut(): Promise<SignOutCurrentOrcaProfileResult> {
    const previous = this.getAuthStatus().cloud ?? null
    let signedOut = false
    for (const listener of this.signOutListeners) {
      listener()
    }
    this.hooks.onBeforeSignOut?.()
    try {
      if (previous) {
        try {
          await this.hooks.onBeforeAccountLeave?.({
            userId: previous.userId,
            ...(previous.email ? { email: previous.email } : {})
          })
        } catch (error) {
          console.warn('[orca-account] could not backfill connector owners before sign-out', error)
          throw new Error(
            "Couldn't save which account owns your agents' connectors, so sign-out was stopped. Try again."
          )
        }
      }
      const result = await signOutCurrentOrcaProfile(this.userDataPath())
      signedOut = true
      return result
    } finally {
      this.hooks.onAfterSignOut?.()
      if (!signedOut) {
        // Restart A's phone relay alongside A's connector when sign-out stopped before clearing A.
        this.hooks.onAuthMutation?.()
      }
    }
  }
}

function authPolicyChanged(previous: OrcaProfileAuthStatus, next: OrcaProfileAuthStatus): boolean {
  return (
    previous.cloud?.activeOrgId !== next.cloud?.activeOrgId ||
    previous.state !== next.state ||
    previous.managedGate?.blocked !== next.managedGate?.blocked ||
    previous.managedGate?.reason !== next.managedGate?.reason ||
    JSON.stringify(previous.capabilities?.flags) !== JSON.stringify(next.capabilities?.flags) ||
    JSON.stringify(previous.capabilities?.teamPolicy) !==
      JSON.stringify(next.capabilities?.teamPolicy)
  )
}
