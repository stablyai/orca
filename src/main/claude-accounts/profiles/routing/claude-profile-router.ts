import {
  claudeAccountUsagePreparation,
  claudeHostLaunchEnv,
  claudeHostLaunchPreparation
} from './claude-account-usage-preparation'
import { claudeSystemDefaultRunsAnotherAccount } from './claude-profile-routed-home'
import { claudeProfileSelectionHomes } from './claude-profile-selection-homes'
import * as launchPreparation from './claude-profile-launch-preparation'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { claudeProfileMissing } from './claude-profile-launch-errors'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { resolveClaudeCommand } from '../../../codex-cli/command'
import * as profilePaths from '../claude-profile-paths'
import type { ClaudeProfileSetupReport } from '../setup/claude-profile-setup'
import { adoptLegacyClaudeProfiles } from '../setup/claude-profile-legacy-adoption'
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
  removeClaudeAccountFolder,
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
  private readonly homesCache: ClaudeProfileHomesCache
  private env: NodeJS.ProcessEnv
  private readonly envReady: Promise<unknown>
  private envResolved: boolean
  private adoption?: Promise<void>
  private adoptionRunning = false
  private readonly legacyProfiles = new Map<string, profilePaths.ClaudeProfileDescriptor>()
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
    this.envResolved = Boolean(args.env)
    this.envReady = args.env
      ? Promise.resolve()
      : resolveLoginShellEnvironment().then((env) => {
          this.env = env
          this.envResolved = true
          // Recompute routing using the resolved System default.
          try {
            this.writePointer()
          } catch (error) {
            console.warn('[claude-profile] Could not update the Claude account pointer:', error)
          }
        })
  }

  get userHome(): string {
    return this.args.userHome ?? homedir()
  }

  selectedProfile(): profilePaths.ClaudeProfileDescriptor | null {
    const id = getSelectedClaudeAccountIdForTarget(this.args.getSettings(), { runtime: 'host' })
    return id ? this.describe(id) : null
  }

  private routedProfile(): profilePaths.ClaudeProfileDescriptor | null {
    const profile = this.selectedProfile()
    return profile && !this.coveredBySystemDefault(profile.accountId) ? profile : null
  }

  accountLogin(accountId: string): ClaudeFolderLogin | null {
    return readClaudeFolderLogin(claudeStateFile(this.accountHome(accountId), this.userHome))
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
    return profilePaths.resolveClaudeDefaultHome(this.userHome, this.userConfigDir())
  }

  /** Never fall back from a missing folder: that would run the wrong account. `identity` names
   *  the selected route before its folder exists; launches and reads still check availability. */
  routedHome(availability: 'checked' | 'identity' = 'checked'): string | null {
    const home = this.routedProfile()?.home ?? null
    if (availability === 'checked' && home !== null && !isDirectory(home)) {
      throw claudeProfileMissing()
    }
    return home
  }

  /** Publish the pointer before starting background setup for the selected profile. */
  async publish(): Promise<void> {
    await this.prepareLegacyProfiles()
    if (!this.writePointer()) {
      return
    }
    // Create missing or covered folders without a login so they can sign in separately.
    const profile = this.selectedProfile()
    if (profile) {
      void launchPreparation.startClaudeProfileRefresh(this.setUp(profile))
    }
  }

  prepareLegacyProfiles(): Promise<void> {
    return (this.adoption ??= this.adoptLegacyAccounts())
  }

  private async adoptLegacyAccounts(): Promise<void> {
    this.adoptionRunning = true
    try {
      await this.envReady
      await adoptLegacyClaudeProfiles({
        accounts: this.args.getSettings().claudeManagedAccounts,
        dataRoot: this.args.dataRoot,
        userHome: this.userHome,
        userConfigDir: this.userConfigDir(),
        prepare: (profile) => {
          this.legacyProfiles.set(profile.accountId, profile)
          return launchPreparation.startClaudeProfileRefresh(this.setUp(profile))
        }
      })
    } finally {
      this.adoptionRunning = false
    }
  }

  private writePointer(): boolean {
    if (this.args.getSettings().claudeManagedAccounts.length === 0) {
      rmSync(this.pointerPath, { force: true })
      return false
    }
    const home = this.routedProfile()?.home ?? ''
    // Avoid rewriting the pointer on every launch.
    if (!existsSync(this.pointerPath) || readFileSync(this.pointerPath, 'utf8') !== home) {
      mkdirSync(dirname(this.pointerPath), { recursive: true, mode: 0o700 })
      writeFileAtomically(this.pointerPath, home, { mode: 0o600 })
    }
    return true
  }

  /** Initial setup must succeed; later refreshes may time out without blocking launch. */
  async prepareLaunch(): Promise<ClaudeRuntimeAuthPreparation> {
    await this.prepareLegacyProfiles()
    const selected = this.selectedProfile()
    // Only fallback routing needs the shell env; account setup waits for it separately.
    if (!selected || !this.accountLogin(selected.accountId)) {
      await this.envReady
    }
    // Login changes since publication can change the route.
    this.writePointer()
    const profile = this.routedProfile()
    if (!profile) {
      return this.preparation()
    }
    await launchPreparation.prepareClaudeProfileForLaunch(
      profile,
      (value) => this.setUp(value),
      this.args.refreshWaitMs
    )
    return this.preparation()
  }

  accountHome(accountId: string): string {
    return this.describe(accountId).home
  }

  async prepareAccount(accountId: string): Promise<string> {
    await this.prepareLegacyProfiles()
    const profile = this.describe(accountId)
    const report = await this.setUp(profile).catch(() => null)
    if (report?.outcome !== 'prepared') {
      throw new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
    }
    return profile.home
  }

  /** Wait for setup before deleting so it cannot recreate the folder. */
  async removeAccount(accountId: string): Promise<void> {
    await this.setups.get(accountId)?.catch(() => {})
    try {
      await removeClaudeAccountFolder(this.args.dataRoot, accountId)
    } finally {
      this.legacyProfiles.delete(accountId)
      this.homesCache.invalidateAccountHomes()
    }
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
    return profilePaths.readUserClaudeConfigDir(this.env)
  }

  private describe(accountId: string): profilePaths.ClaudeProfileDescriptor {
    return (
      this.legacyProfiles.get(accountId) ??
      profilePaths.describeClaudeProfile(this.args.dataRoot, accountId, {
        executionHostId: 'local',
        runtime: 'host'
      })
    )
  }

  /** Reuse in-flight setup per account. */
  private setUp(profile: profilePaths.ClaudeProfileDescriptor): Promise<ClaudeProfileSetupReport> {
    const running = this.setups.get(profile.accountId)
    if (running) {
      return running
    }
    const run = this.runSetup(profile).finally(() => this.setups.delete(profile.accountId))
    this.setups.set(profile.accountId, run)
    return run
  }

  private async runSetup(
    profile: profilePaths.ClaudeProfileDescriptor
  ): Promise<ClaudeProfileSetupReport> {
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

  launchEnv(): ClaudeEnvPatch {
    return claudeHostLaunchEnv(this.pointerPath, this.routedHome())
  }

  /** A broken account selection must not prevent opening a terminal. */
  terminalEnv(target?: ClaudeAccountSelectionTarget): ClaudeEnvPatch {
    // Pass the pointer without waiting on the guest.
    if (target?.runtime === 'wsl') {
      return { [CLAUDE_PROFILE_POINTER_ENV]: `~/${wslClaudeProfilePointer(this.args.dataRoot)}` }
    }
    // Save the user's value so the shell function can restore it on System default.
    const userConfigDir = profilePaths.readUserClaudeConfigDirAsSet(this.env)
    const base: ClaudeEnvPatch = {
      [CLAUDE_PROFILE_POINTER_ENV]: this.pointerPath,
      ...(userConfigDir ? { [CLAUDE_USER_CONFIG_DIR_ENV]: userConfigDir } : {})
    }
    // Defer routing until the shell env resolves; the shell function will read the updated pointer.
    if (!this.envResolved || this.adoptionRunning) {
      return base
    }
    try {
      this.writePointer()
      // Refresh without delaying terminal creation.
      const profile = this.routedProfile()
      if (profile) {
        void launchPreparation.startClaudeProfileRefresh(this.setUp(profile))
      }
      return { ...base, ...this.launchEnv() }
    } catch {
      return base
    }
  }

  preparation(): ClaudeRuntimeAuthPreparation {
    return claudeHostLaunchPreparation(this, this.routedProfile())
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
    const legacy = Array.from(this.legacyProfiles.values(), (profile) => profile.home)
    return listClaudeProfileHomes(this.args.dataRoot).concat(legacy)
  }

  /** Async listing of every account folder on this host, cached by claude-profiles dir stat. */
  accountHomesAsync(): Promise<string[]> {
    return this.homesCache.accountHomesAsync()
  }
}
