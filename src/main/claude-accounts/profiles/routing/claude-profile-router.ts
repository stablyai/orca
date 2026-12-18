import {
  claudeAccountUsagePreparation,
  claudeHostLaunchEnv,
  claudeHostLaunchPreparation
} from './claude-account-usage-preparation'
import { claudeSystemDefaultRunsAnotherAccount } from './claude-profile-routed-home'
import { claudeProfileSelectionHomes } from './claude-profile-selection-homes'
import * as profileLifecycle from './claude-profile-launch-preparation'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { claudeProfileMissing } from './claude-profile-launch-errors'
import { pinnedAccountUnavailable } from '../../../providers/accounts/workspace-account-pin'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import * as claudePin from './claude-profile-project-pin'
import { resolveClaudeCommand } from '../../../codex-cli/command'
import {
  describeClaudeProfile,
  type ClaudeProfileDescriptor,
  readUserClaudeConfigDir,
  readUserClaudeConfigDirAsSet,
  resolveClaudeDefaultHome
} from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { runClaudeProfileSetupInWorker } from '../setup/claude-profile-setup-worker'
import type { ClaudeEnvPatch } from '../../runtime-auth/environment'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import {
  findClaudeAccount,
  getSelectedClaudeAccountIdForTarget,
  type ClaudeAccountSelectionTarget
} from '../../selection/runtime-selection'
import { wslClaudeProfilePointer } from '../wsl/claude-profile-wsl-paths'
import {
  ClaudeProfileHomesCache,
  isDirectory,
  listClaudeProfileHomes
} from '../claude-profile-homes'
import {
  claudeStateFile,
  claudeStateFileAsync,
  readClaudeFolderLogin,
  readClaudeFolderLoginAsync,
  isSameClaudeLogin,
  type ClaudeFolderLogin
} from '../../sign-in/claude-account-folder'
import { resolveLoginShellEnvironment } from '../../../startup/shell-environment/login-shell-environment'

export type ClaudeProfileRouterSettings = Pick<
  GlobalSettings,
  | 'claudeManagedAccounts'
  | 'activeClaudeManagedAccountId'
  | 'activeClaudeManagedAccountIdsByRuntime'
  | 'agentStatusHooksEnabled'
  | 'disabledTuiAgents'
>

/** Mirror the settings selection to a pointer file for Claude in existing terminals. */
export class ClaudeProfileRouter {
  readonly pointerPath: string
  private readonly setups = new Map<string, Promise<ClaudeProfileSetupReport>>()
  readonly removalLock = profileLifecycle.createAccountRemovalLock()
  private readonly homesCache: ClaudeProfileHomesCache
  private env: NodeJS.ProcessEnv
  private readonly envReady: Promise<unknown>
  /** False until the login shell's CLAUDE_CONFIG_DIR is known. */
  shellEnvResolved: boolean
  constructor(
    private readonly args: {
      getSettings: () => ClaudeProfileRouterSettings
      dataRoot: string
      userHome?: string
      env?: NodeJS.ProcessEnv
      runSetup?: typeof runClaudeProfileSetupInWorker
      refreshWaitMs?: number
    }
  ) {
    this.homesCache = new ClaudeProfileHomesCache(args.dataRoot)
    this.pointerPath = join(args.dataRoot, 'claude-profiles', 'selected-host')
    this.env = args.env ?? process.env
    // Dock launches lack CLAUDE_CONFIG_DIR exported by shell startup files.
    this.shellEnvResolved = Boolean(args.env)
    this.envReady = args.env
      ? Promise.resolve()
      : resolveLoginShellEnvironment().then(async (env) => {
          this.env = env
          this.shellEnvResolved = true
          // Recompute routing using the resolved System default.
          try {
            await this.writePointer()
          } catch (error) {
            console.warn('[claude-profile] Could not update the Claude account pointer:', error)
          }
        })
  }

  get userHome(): string {
    return this.args.userHome ?? homedir()
  }

  selectedProfile(): ClaudeProfileDescriptor | null {
    const id = getSelectedClaudeAccountIdForTarget(this.args.getSettings(), { runtime: 'host' })
    return id ? this.describe(id) : null
  }

  /** The pinned account when a launch has one, else the selection. */
  launchProfile(pin?: string | null): ClaudeProfileDescriptor | null {
    return pin ? claudePin.pinnedProfile(pin, (id) => this.describe(id)) : this.selectedProfile()
  }

  private routedProfile(pinnedAccountId?: string | null): ClaudeProfileDescriptor | null {
    const profile = this.launchProfile(pinnedAccountId)
    return profile && !this.coveredBySystemDefault(profile.accountId) ? profile : null
  }

  accountLogin(accountId: string): ClaudeFolderLogin | null {
    return readClaudeFolderLogin(claudeStateFile(this.accountHome(accountId), this.userHome))
  }

  savedAccounts(): readonly ClaudeManagedAccount[] {
    return this.args.getSettings().claudeManagedAccounts
  }

  systemDefaultLogin(maxAgeMs = 0): ClaudeFolderLogin | null {
    return readClaudeFolderLogin(claudeStateFile(this.userConfigDir(), this.userHome), maxAgeMs)
  }

  async systemDefaultLoginAsync(): Promise<ClaudeFolderLogin | null> {
    const stateFile = await claudeStateFileAsync(this.userConfigDir(), this.userHome)
    return readClaudeFolderLoginAsync(stateFile)
  }

  /** Reuse a matching System default login until a legacy account signs in separately. */
  coveredBySystemDefault(accountId: string): boolean {
    if (this.accountLogin(accountId)) {
      return false
    }
    const saved = this.savedAccount(accountId)
    const systemDefault = this.systemDefaultLogin()
    return Boolean(saved && systemDefault && isSameClaudeLogin(saved, systemDefault))
  }

  savedAccount(accountId: string): ClaudeManagedAccount | undefined {
    return findClaudeAccount(this.args.getSettings(), accountId)
  }

  systemDefaultHome(): string {
    return resolveClaudeDefaultHome(this.userHome, this.userConfigDir())
  }

  /** Never fall back from a missing folder: that would run the wrong account. `identity` names
   *  the selected route before its folder exists; launches and reads still check availability. */
  routedHome(availability: 'checked' | 'identity' = 'checked', pin?: string | null): string | null {
    const home = this.routedProfile(pin)?.home ?? null
    if (availability === 'checked' && home !== null && !isDirectory(home)) {
      throw pin ? pinnedAccountUnavailable('claude') : claudeProfileMissing()
    }
    return home
  }

  /** Publish the pointer before starting background setup. */
  async publish(): Promise<void> {
    const refreshed = this.writePointer()
    await refreshed
    // Create missing or covered folders without a login so they can sign in separately.
    const profile = refreshed && this.selectedProfile()
    if (profile) {
      this.setUpInBackground(profile)
    }
  }

  /** Also run by usage polls, so a System default login change reaches pinned panes' pointers.
   *  Writes the selection pointer now and resolves once pinned ones are refreshed; null without
   *  saved accounts. */
  writePointer(): Promise<void> | null {
    if (this.args.getSettings().claudeManagedAccounts.length === 0) {
      rmSync(this.pointerPath, { force: true })
      return null
    }
    return claudePin.publishClaudePointers(this, this.removalLock, () =>
      claudePin.writeClaudePointerFile(this.pointerPath, this.routedProfile()?.home ?? '')
    )
  }

  private setUpInBackground(profile: ClaudeProfileDescriptor): void {
    this.setUp(profile).catch((error: unknown) => {
      console.warn('[claude-profile] Account setup failed:', error)
    })
  }

  /** Initial setup must succeed; later refreshes may time out without blocking launch. */
  async prepareLaunch(target?: claudePin.AccountPinTarget): Promise<ClaudeRuntimeAuthPreparation> {
    const pinned = await claudePin.resolvedLaunchPin(this, target, this.envReady)
    const selected = this.launchProfile(pinned)
    // Only fallback routing needs the shell env; account setup waits for it separately.
    if (!selected || !this.accountLogin(selected.accountId)) {
      await this.envReady
    }
    // Login changes since publication can change the route.
    await this.writePointer()
    const profile = this.routedProfile(claudePin.revalidatedPin(this, pinned, this.removalLock))
    if (profile) {
      await profileLifecycle.prepareClaudeProfileForLaunch(
        profile,
        (value) => this.setUp(value),
        this.args.refreshWaitMs
      )
    }
    return this.preparation(pinned)
  }

  /** Public so pinned launches can name an account's folder and its pointer. */
  accountHome(accountId: string): string {
    return this.describe(accountId).home
  }

  async prepareAccount(accountId: string): Promise<string> {
    const profile = this.describe(accountId)
    const report = await this.setUp(profile).catch(() => null)
    if (report?.outcome !== 'prepared') {
      throw new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
    }
    return profile.home
  }

  /** Wait for setup before deleting so it cannot recreate the folder or race junction unlinking. */
  removeAccount(accountId: string): Promise<void> {
    return this.removalLock.remove(this.args.dataRoot, accountId, this.setups, this.homesCache)
  }

  /** A legacy snapshot records copy-based account switching. */
  copiedLoginIntoSystemDefault(): boolean {
    return (
      !this.homesCache.copiedLoginMarkerKnownAbsent &&
      existsSync(this.homesCache.copiedLoginMarkerPath())
    )
  }

  /** Non-blocking marker check for usage polling; caches definitive absence on this host. */
  copiedLoginIntoSystemDefaultAsync(): Promise<boolean> {
    return this.homesCache.copiedLoginIntoSystemDefaultAsync()
  }

  userConfigDir(): string | undefined {
    return readUserClaudeConfigDir(this.env)
  }

  /** Trimmed but unresolved: Claude Code keys its Keychain login on the literal spelling. */
  userConfigDirAsSet(): string | undefined {
    return readUserClaudeConfigDirAsSet(this.env)?.trim()
  }

  private describe(accountId: string): ClaudeProfileDescriptor {
    return describeClaudeProfile(this.args.dataRoot, accountId, {
      executionHostId: 'local',
      runtime: 'host'
    })
  }

  /** Reuse in-flight setup per account. */
  private setUp(profile: ClaudeProfileDescriptor): Promise<ClaudeProfileSetupReport> {
    const running = this.setups.get(profile.accountId)
    if (running) {
      return running
    }
    const run = this.runSetup(profile).finally(() => this.setups.delete(profile.accountId))
    this.setups.set(profile.accountId, run)
    return run
  }

  private async runSetup(profile: ClaudeProfileDescriptor): Promise<ClaudeProfileSetupReport> {
    await this.removalLock.wait(profile.accountId)?.catch(() => {})
    await this.envReady
    const hooks = isAgentStatusHooksEnabledForAgent(this.args.getSettings(), 'claude')
    const claudeVersion = hooks ? await probeRecentClaudeCliVersion(resolveClaudeCommand()) : null
    try {
      const report = await (this.args.runSetup ?? runClaudeProfileSetupInWorker)({
        dataRoot: this.args.dataRoot,
        profile,
        userHome: this.userHome,
        userConfigDir: this.userConfigDir(),
        hooks,
        claudeVersion: claudeVersion ?? undefined
      })
      if (report.outcome === 'prepared') {
        await getClaudeAgentViewService(this.args.dataRoot).prepareProfile(profile.home)
      }
      if (report.outcome === 'refused' || report.warnings.length > 0) {
        console.warn('[claude-profile] Account setup was incomplete:', report)
      }
      return report
    } finally {
      this.homesCache.invalidateAccountHomes()
    }
  }

  launchEnv(pinnedAccountId?: string | null, pointerPath = this.pointerPath): ClaudeEnvPatch {
    return claudeHostLaunchEnv(pointerPath, this.routedHome('checked', pinnedAccountId))
  }

  /** A broken account selection must not prevent opening a terminal. */
  terminalEnv(target?: ClaudeAccountSelectionTarget): ClaudeEnvPatch {
    // Pass the pointer without waiting on the guest.
    if (target?.runtime === 'wsl') {
      return { [CLAUDE_PROFILE_POINTER_ENV]: `~/${wslClaudeProfilePointer(this.args.dataRoot)}` }
    }
    // Save the user's value so the shell function can restore it on System default.
    const userConfigDir = readUserClaudeConfigDirAsSet(this.env)
    const pin = claudePin.pinnedClaudePointer(this, target, this.pointerPath)
    const base: ClaudeEnvPatch = {
      [CLAUDE_PROFILE_POINTER_ENV]: pin.pointer,
      ...(userConfigDir ? { [CLAUDE_USER_CONFIG_DIR_ENV]: userConfigDir } : {})
    }
    // Defer routing until the shell env resolves; the shell function will read the updated pointer.
    if (!this.shellEnvResolved || pin.unavailable) {
      return base
    }
    try {
      claudePin.refreshInBackground(this.writePointer())
      // Refresh without delaying terminal creation.
      const profile = this.routedProfile(pin.accountId)
      if (profile) {
        this.setUpInBackground(profile)
      }
      return { ...base, ...this.launchEnv(pin.accountId, pin.pointer) }
    } catch {
      return base
    }
  }

  preparation(pinnedAccountId?: string | null): ClaudeRuntimeAuthPreparation {
    return claudeHostLaunchPreparation(this, this.routedProfile(pinnedAccountId), pinnedAccountId)
  }

  /** Compare pre-routing terminals against the selection; null means no account is selected. */
  systemDefaultRunsAnotherAccount(): boolean | null {
    return claudeSystemDefaultRunsAnotherAccount(this)
  }

  routesToAccount(): boolean {
    return this.routedProfile() !== null
  }

  /** Read usage from the same login the account would launch with. */
  accountUsagePreparation(accountId: string): ClaudeRuntimeAuthPreparation {
    return claudeAccountUsagePreparation(this, accountId)
  }

  async accountSelectionHomes(launchEnv: NodeJS.ProcessEnv = process.env): Promise<string[]> {
    return claudeProfileSelectionHomes(this, this.args.getSettings(), this.envReady, launchEnv)
  }

  /** Every account folder on this host, selected or not. */
  accountHomes(): string[] {
    return listClaudeProfileHomes(this.args.dataRoot)
  }

  /** Async listing of every account folder on this host, cached by claude-profiles dir stat. */
  accountHomesAsync(options?: { strictErrors?: boolean }): Promise<string[]> {
    return this.homesCache.accountHomesAsync(options)
  }
}
