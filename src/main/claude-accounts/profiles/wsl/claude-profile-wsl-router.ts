import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import {
  requireRunningForReads,
  requireRunningNow,
  type RequireRunning,
  WslAddressChecks
} from './claude-profile-wsl-address'
import { lstat, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE
} from '#shared/agent-accounts/claude/claude-profile-routing'
import { parseWslUncPath, toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { getWslHomeAsync, listRunningWslDistrosAsync } from '../../../wsl/discovery/distro-catalog'
import { hasCachedWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { runWslProcess, type WslSpec } from '../../../wsl/execution/wsl-runner'
import { describeWslProcessFailure } from '../../../wsl/execution/wsl-process-failure'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { claudeProfileMarkerPath, type ClaudeProfileDescriptor } from '../claude-profile-paths'
import type { ClaudeProfileRouterSettings } from '../routing/claude-profile-router'
import {
  claudeProfileMissing,
  claudeProfileSetupFailed
} from '../routing/claude-profile-launch-errors'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import {
  isSameClaudeLogin,
  readClaudeFolderLoginAsync,
  type ClaudeFolderLogin
} from '../../sign-in/claude-account-folder'
import { MERGE_PENDING_SUFFIX } from '../../../filesystem/merged-directory-link'
import { CLAUDE_PROFILE_HISTORY_DIRS } from '../setup/claude-profile-history'
import { runWslClaudeProfileSetup } from './claude-profile-wsl-setup'
import { wslClaudeProfile, wslClaudeProfilePointer } from './claude-profile-wsl-paths'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import {
  findClaudeAccount,
  findSelectedClaudeAccount,
  getClaudeWslSelectionKey
} from '../../selection/runtime-selection'

const LOGIN_REMAINS = 'login'
const PRIVATE_HISTORY_KEPT = 'private_history_kept'
const CLEANUP_FAILED = 'cleanup_failed'
const REMOVE_SAVED_PROFILE = `
root=$1; saved=$2; home="$root/home"; failed=0; login=0; swept=0
if [ -L "$root" ] || [ ! -d "$root" ]; then [ ! -L "$root" ] && [ ! -e "$root" ] || rm -f -- "$root" || echo ${CLEANUP_FAILED}; exit 0; fi
kept() {
  case "$1" in
    ${[...CLAUDE_PROFILE_HISTORY_DIRS, 'history.jsonl', 'history.jsonl.orca-profile-*', ...CLAUDE_PROFILE_HISTORY_DIRS.map((d) => `${d}${MERGE_PENDING_SUFFIX}`)].join('|')}) return 0 ;;
    ${CLAUDE_PROFILE_HISTORY_DIRS.map((d) => `${d}.[0-9]*${MERGE_PENDING_SUFFIX}`).join('|')}) ts=\${1%${MERGE_PENDING_SUFFIX}}; ts=\${ts#*.}; case "$ts" in ""|*[!0-9]*) return 1 ;; *) return 0 ;; esac ;;
    *) return 1 ;;
  esac
}
drop() { n=\${1##*/}; if kept "$n"; then [ "$saved" != 1 ] && { [ -L "$1" ] || [ "$n" = history.jsonl.orca-profile-link ]; }; else return 0; fi; }
match() { if [ "$1" = -f ]; then [ -L "$2" ]; else [ -e "$2" ] && [ ! -L "$2" ]; fi; }
set --
for dir in "$home" "$root"/.reauth-*; do [ ! -L "$dir" ] && [ -d "$dir" ] || continue; for f in .credentials.json .claude.json .config.json settings.json; do { [ -e "$dir/$f" ] || [ -L "$dir/$f" ]; } && set -- "$@" "$dir/$f"; done; done
[ "$#" -gt 0 ] && { rm -rf -- "$@" || failed=1; }
pass() {
  op=$1; set --
  if [ "$op" = -f ]; then [ -L "$home" ] && set -- "$@" "$home"; elif [ ! -L "$home" ] && [ -e "$home" ] && [ ! -d "$home" ]; then set -- "$@" "$home"; fi
  if [ ! -L "$home" ] && [ -d "$home" ]; then for e in "$home"/* "$home"/.[!.]* "$home"/..?*; do match "$op" "$e" && drop "$e" && set -- "$@" "$e"; [ "$#" -ge 500 ] && { rm "$op" -- "$@" || failed=1; set --; }; done; fi
  for e in "$root"/* "$root"/.[!.]* "$root"/..?*; do [ "$e" != "$home" ] && match "$op" "$e" && set -- "$@" "$e"; [ "$#" -ge 500 ] && { rm "$op" -- "$@" || failed=1; set --; }; done
  [ "$#" -gt 0 ] && { rm "$op" -- "$@" || failed=1; }
}
pass -f; pass -rf; rmdir -- "$home" "$root" 2>/dev/null || true
if [ -d "$root" ]; then
  for op in -f -rf; do
    set --
    for dir in "$home" "$root"/.reauth-*; do
      [ ! -L "$dir" ] && [ -d "$dir" ] || continue; [ -r "$dir" ] && [ -x "$dir" ] || { failed=1; login=1; continue; }
      for tmp in "$dir"/.credentials.json.*; do match "$op" "$tmp" && set -- "$@" "$tmp"; [ "$#" -ge 500 ] && { swept=1; rm "$op" -- "$@" || failed=1; set --; }; done
    done
    [ "$#" -gt 0 ] && { swept=1; rm "$op" -- "$@" || failed=1; }
  done
  for dir in "$home" "$root"/.reauth-*; do [ ! -L "$dir" ] && [ -d "$dir" ] || continue; for tmp in "$dir"/.credentials.json.*; do { [ -e "$tmp" ] || [ -L "$tmp" ]; } && login=1; done; { [ -e "$dir/.credentials.json" ] || [ -L "$dir/.credentials.json" ]; } && login=1; done
  [ "$swept" = 1 ] && [ "$login" = 0 ] && rmdir -- "$home" "$root"/.reauth-* "$root" 2>/dev/null || true
fi
[ "$login" = 1 ] && echo ${LOGIN_REMAINS}; [ "$failed" = 1 ] && echo ${CLEANUP_FAILED}
if [ ! -L "$home" ] && [ -d "$home" ]; then
  for e in "$home"/* "$home"/.[!.]* "$home"/..?*; do [ -e "$e" ] && [ ! -L "$e" ] && [ "\${e##*/}" != history.jsonl.orca-profile-link ] && kept "\${e##*/}" && { echo ${PRIVATE_HISTORY_KEPT}; break; }; done
fi
exit 0`

/** Route each distro through guest-owned profiles, history links, and selection pointers. */
export class ClaudeWslProfileRouter {
  private readonly setups = new Map<string, Promise<void>>()
  private readonly checks = new WslAddressChecks(() => this.args.getSettings(), this.setups)
  constructor(
    private readonly args: {
      getSettings: () => ClaudeProfileRouterSettings
      /** The host's data folder; it names the guest pointer per Orca build. */
      dataRoot: string
    }
  ) {}

  private accountIn(distro: string): boolean {
    const key = getClaudeWslSelectionKey(distro)
    return this.args
      .getSettings()
      .claudeManagedAccounts.some(
        (account) =>
          account.managedAuthRuntime === 'wsl' &&
          getClaudeWslSelectionKey(account.wslDistro) === key
      )
  }

  /** Distros with an account; one a list still names while it stops counts as stopped. */
  async accountDistros(): Promise<{ distro: string; running: boolean }[]> {
    const distros = new Map<string, string>()
    for (const { managedAuthRuntime, wslDistro } of this.args.getSettings().claudeManagedAccounts) {
      const distro = managedAuthRuntime === 'wsl' && wslDistro?.trim()
      if (distro) {
        distros.set(getClaudeWslSelectionKey(distro), distro)
      }
    }
    // No WSL account means nothing to publish: skip the `wsl.exe` list (#28000).
    if (distros.size === 0) {
      return []
    }
    const listed = await listRunningWslDistrosAsync({ requireConfirmed: true }).catch(() => [])
    const running = new Set(listed.map(getClaudeWslSelectionKey))
    return Promise.all(
      [...distros].map(async ([key, distro]) => ({
        distro,
        running: running.has(key) && !(await blockedWslDistroForPath('', distro))
      }))
    )
  }

  private async homeOf(distro: string, requireRunning?: RequireRunning): Promise<string> {
    if (!hasCachedWslHome(distro)) {
      await requireRunning?.()
    }
    const home = parseWslUncPath((await getWslHomeAsync(distro)) ?? '')?.linuxPath
    if (!home?.startsWith('/')) {
      throw new Error(`Could not read the home folder of WSL distro ${distro}.`)
    }
    return home
  }

  private async resolve(
    distro: string,
    action: 'use' | 'publish' | 'remove' = 'use',
    requireRunning?: RequireRunning
  ) {
    const home = await this.homeOf(distro, requireRunning)
    const selected = this.selectedProfile(home, distro)
    const profile = await this.routed(distro, home, selected, requireRunning)
    if (action !== 'remove') {
      void this.checks.scan(distro, home, selected?.accountId, action === 'publish').catch(() => {})
    }
    return { home, selected, profile }
  }

  /** Reuse a matching guest System default login until the account signs in separately. */
  private async routed(
    distro: string,
    home: string,
    selected: ClaudeProfileDescriptor | null,
    requireRunning?: RequireRunning
  ): Promise<ClaudeProfileDescriptor | null> {
    if (!selected) {
      return null
    }
    await requireRunning?.()
    if (await guestLogin(distro, posix.join(selected.home, '.claude.json'))) {
      return selected
    }
    const saved = findClaudeAccount(this.args.getSettings(), selected.accountId)
    await requireRunning?.()
    const systemDefault = await guestLogin(distro, posix.join(home, '.claude.json'))
    return saved && systemDefault && isSameClaudeLogin(saved, systemDefault) ? null : selected
  }

  private selectedProfile(home: string, distro: string): ClaudeProfileDescriptor | null {
    const account = findSelectedClaudeAccount(this.args.getSettings(), {
      runtime: 'wsl',
      wslDistro: distro
    })
    return account ? wslClaudeProfile(home, distro, account.id).profile : null
  }

  private pointerIn(home: string): string {
    return posix.join(home, wslClaudeProfilePointer(this.args.dataRoot))
  }

  /** Publish the pointer before background setup; remove it when no accounts remain. */
  async publish(distro: string): Promise<void> {
    const { home, selected, profile } = await this.resolve(distro, 'publish')
    if (!this.accountIn(distro)) {
      await runGuest(distro, {
        script: 'rm -f -- "$1"',
        args: [this.pointerIn(home)],
        loginPath: 'none'
      })
      return
    }
    await writePointer(distro, this.pointerIn(home), profile?.home ?? '')
    // Create missing or covered folders so the account can sign in separately.
    if (selected) {
      this.setUpInBackground(distro, home, selected.accountId)
    }
  }

  private setUpInBackground(distro: string, home: string, accountId: string): void {
    this.setUp(distro, home, accountId, requireRunningNow(distro)).catch((error: unknown) => {
      console.warn('[claude-profile] WSL account setup failed:', error)
    })
  }

  /** Wait for initial setup; later refreshes run in the background. A push never starts the distro. */
  async prepareLaunch(
    distro: string,
    purpose: 'launch' | 'push' = 'launch'
  ): Promise<ClaudeRuntimeAuthPreparation> {
    const requireRunning = purpose === 'push' ? requireRunningNow(distro) : undefined
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await requireRunning?.()
      const { home, selected, profile } = await this.resolve(distro)
      const prepared = profile && (await hasMarker(distro, profile))
      const check =
        profile && purpose === 'launch' && this.checks.forLaunch(distro, home, profile.accountId)
      let setupError: unknown = null
      if (profile && !prepared) {
        const setUp = requireRunning
          ? this.setUp(distro, home, profile.accountId, requireRunning)
          : this.setUpForUse(distro, home, profile.accountId)
        await setUp.catch(async (error: unknown) => {
          // A stopped distro is reported as that, so the push waits for it to run.
          await requireRunning?.()
          console.warn('[claude-profile] WSL account setup failed:', error)
          setupError = claudeProfileSetupFailed()
        })
      } else if (profile) {
        // Starting guest Node for each refresh would delay launches.
        this.setUpInBackground(distro, home, profile.accountId)
      }
      if (!setupError && check && (await withTimeout(check, 2000, 'timeout')) === 'failed') {
        setupError = claudeProfileSetupFailed()
      }
      if (!setupError && this.accountIn(distro)) {
        await requireRunning?.()
        const pointerProfile = await this.routed(distro, home, selected)
        if (this.selectedProfile(home, distro)?.accountId !== selected?.accountId) {
          continue
        }
        await writePointer(distro, this.pointerIn(home), pointerProfile?.home ?? '', requireRunning)
      }
      // A switch during setup or publication supersedes the previous account's result.
      if (this.selectedProfile(home, distro)?.accountId !== selected?.accountId) {
        continue
      }
      if (setupError) {
        throw setupError
      }
      return this.preparationFor(distro, home, profile, selected?.accountId ?? null)
    }
    throw launchAccountFencedError('the Claude account kept changing while the launch was prepared')
  }

  /** Compare pre-routing terminals against the selection; null means no account is selected. */
  async systemDefaultRunsAnotherAccount(distro: string): Promise<boolean | null> {
    const { home, selected } = await this.resolve(distro)
    if (!selected) {
      return null
    }
    const login =
      (await guestLogin(distro, posix.join(selected.home, '.claude.json'))) ??
      findClaudeAccount(this.args.getSettings(), selected.accountId)
    const systemDefault = await guestLogin(distro, posix.join(home, '.claude.json'))
    return !login || !systemDefault || !isSameClaudeLogin(login, systemDefault)
  }

  /** Read usage from the same guest login the account would launch with. */
  async accountUsagePreparation(
    distro: string,
    accountId: string,
    requireRunning: RequireRunning
  ): Promise<ClaudeRuntimeAuthPreparation> {
    const home = await this.homeOf(distro, requireRunning)
    const { profile } = wslClaudeProfile(home, distro, accountId)
    const routed = await this.routed(distro, home, profile, requireRunning)
    void this.checks
      .scan(distro, home, this.selectedProfile(home, distro)?.accountId)
      .catch(() => {})
    return this.preparationFor(distro, home, routed, accountId)
  }

  /** For the background usage check: every step refuses once the distro stopped. */
  async preparation(distro: string): Promise<ClaudeRuntimeAuthPreparation> {
    const requireRunning = requireRunningForReads(distro)
    const { home, selected, profile } = await this.resolve(distro, 'use', requireRunning)
    if (profile) {
      await requireRunning()
      await this.assertPresent(distro, profile)
    }
    return this.preparationFor(distro, home, profile, selected?.accountId ?? null)
  }

  async prepareAccount(distro: string, accountId: string): Promise<string> {
    const { home } = await this.resolve(distro)
    const { profile } = wslClaudeProfile(home, distro, accountId)
    await this.setUpForUse(distro, home, accountId).catch((error: unknown) => {
      console.warn('[claude-profile] WSL account setup failed:', error)
      throw new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE)
    })
    return profile.home
  }

  /** Wait for setup so it cannot recreate the folder; guest cleanup preserves history. */
  async removeAccount(
    distro: string,
    accountId: string
  ): Promise<EventProps<'claude_account_removed'>['result']> {
    let saved = false
    let markers: Set<string>
    try {
      await this.setups.get(accountId)?.catch(() => {})
      await this.checks.remove(accountId)
      const { home } = await this.resolve(distro, 'remove')
      const folder = posix.dirname(wslClaudeProfile(home, distro, accountId).profile.home)
      saved = Boolean(findClaudeAccount(this.args.getSettings(), accountId))
      const result = await runGuest(distro, {
        script: REMOVE_SAVED_PROFILE,
        args: [folder, saved ? '1' : '0'],
        loginPath: 'none'
      })
      markers = new Set(result.split(/\r?\n/).filter(Boolean))
    } catch (error) {
      console.warn(`[claude-profile] Could not remove the account folder in WSL ${distro}:`, error)
      return 'cleanup_failed'
    }
    if (saved && markers.has(LOGIN_REMAINS)) {
      throw new Error('The Claude login remains in the WSL account folder.')
    }
    return markers.has(CLEANUP_FAILED)
      ? 'cleanup_failed'
      : markers.has(PRIVATE_HISTORY_KEPT)
        ? 'private_history_kept'
        : 'no_private_history'
  }

  /** Falling back would run the wrong account. */
  private async assertPresent(distro: string, profile: ClaudeProfileDescriptor) {
    if (!(await guestStat(distro, profile.home))?.isDirectory()) {
      throw claudeProfileMissing()
    }
  }

  private preparationFor(
    distro: string,
    home: string,
    profile: ClaudeProfileDescriptor | null,
    readingAccountId: string | null = profile?.accountId ?? null
  ): ClaudeRuntimeAuthPreparation {
    const configHome = profile?.home ?? posix.join(home, '.claude')
    return {
      configDir: toWindowsWslPath(configHome, distro),
      runtime: 'wsl',
      wslDistro: distro,
      wslLinuxConfigDir: configHome,
      envPatch: {
        [CLAUDE_PROFILE_POINTER_ENV]: `~/${wslClaudeProfilePointer(this.args.dataRoot)}`,
        ...(profile
          ? { CLAUDE_CONFIG_DIR: profile.home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: profile.home }
          : {})
      },
      provenance: profile ? `profile:${profile.accountId}:wsl:${distro}` : `wsl:${distro}:system`,
      readingAccount: { accountId: readingAccountId, runtime: 'wsl', wslDistro: distro }
    }
  }

  /** May start the distro, so a joined background setup that gave up is done again. */
  private async setUpForUse(distro: string, home: string, accountId: string): Promise<void> {
    const joined = this.setups.get(accountId)
    const done = await joined?.then(
      () => true,
      () => false
    )
    if (!done) {
      await this.setUp(distro, home, accountId)
    }
  }

  /** Reuse in-flight setup per account. */
  private setUp(
    distro: string,
    home: string,
    accountId: string,
    requireRunning?: () => Promise<void>
  ): Promise<void> {
    const running = this.setups.get(accountId)
    if (running) {
      return running
    }
    const run = this.checks
      .check(distro, home, accountId)
      .then(() => runWslClaudeProfileSetup(distro, home, accountId, requireRunning))
      .finally(() => this.setups.delete(accountId))
    this.setups.set(accountId, run)
    return run
  }
}

function guestLogin(distro: string, stateFile: string): Promise<ClaudeFolderLogin | null> {
  return readClaudeFolderLoginAsync(toWindowsWslPath(stateFile, distro))
}

// Read over the share to avoid spawning a guest process for stats.
async function guestStat(distro: string, linuxPath: string) {
  return lstat(toWindowsWslPath(linuxPath, distro)).catch(() => null)
}

async function hasMarker(distro: string, profile: ClaudeProfileDescriptor): Promise<boolean> {
  return (await guestStat(distro, claudeProfileMarkerPath(profile)))?.isFile() ?? false
}

/** Read over the share first to avoid a guest process when the pointer is unchanged. */
async function writePointer(
  distro: string,
  pointer: string,
  home: string,
  requireRunning?: () => Promise<void>
): Promise<void> {
  // Bound share reads so startup publication can fall back to a guest write.
  const current = await Promise.race([
    readFile(toWindowsWslPath(pointer, distro), 'utf8').catch(() => null),
    new Promise<null>((resolve) => setTimeout(resolve, 2_000, null).unref())
  ])
  if (current === home) {
    return
  }
  await requireRunning?.()
  // wsl.exe --exec rejects an empty argument (E_INVALIDARG), and System default writes ''; pass content on stdin.
  await runGuest(distro, {
    // A selection and the push to the distro's host write at once: a shared temp name fails one.
    script:
      'umask 077; mkdir -p -- "${1%/*}" && cat > "$1.$$.tmp" && mv -f -- "$1.$$.tmp" "$1" || { rm -f -- "$1.$$.tmp"; exit 1; }',
    args: [pointer],
    input: home,
    loginPath: 'none'
  })
}

async function runGuest(distro: string, spec: WslSpec, timeoutMs = 15_000): Promise<string> {
  const result = await runWslProcess({ ...spec, distro, timeoutMs, maxOutputBytes: 256 * 1024 })
  if (result.code !== 0 || result.timedOut) {
    throw new Error(`WSL ${distro}: ${describeWslProcessFailure(result)}`)
  }
  if (spec.script === REMOVE_SAVED_PROFILE && result.stderr?.trim()) {
    console.warn(`[claude-profile] WSL ${distro} cleanup: ${result.stderr.trim()}`)
  }
  return result.stdout.trim()
}

/** Run a short guest shell step for WSL re-auth staging. */
export async function runWslClaudeStagingScript(
  distro: string,
  script: string,
  args: string[],
  input?: string
): Promise<void> {
  await runGuest(distro, { script, args, input, loginPath: 'none' })
}
