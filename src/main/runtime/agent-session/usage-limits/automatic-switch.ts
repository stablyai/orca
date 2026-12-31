import { clearDisabledTerminalSwitches } from '../../terminal/recovery/terminal-limit-availability'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { continuesAfterUsageLimit } from '#shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import type { AutomaticAccountSwitchProvider } from '#shared/settings/host-owned-settings'
import { isNewWorkPaused } from '#shared/settings/new-work-pause'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type { AutomaticSwitchProvider } from '../../../providers/accounts/automatic-switch-adapter'
import { wslMovedChatFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import { isWslGuestProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { createUnsentTextPaneMover } from '../../session-lifecycle/projection/unsent-text-pane-mover'
import type { AgentUsageLimitsDeps } from '../agent-usage-limits-contract'
import { tellPaneHeld } from './held-pane-notice'
import {
  hostShellEnvironment,
  hostShellEnvironmentRevision
} from '../environment/structured-agent-shell-environment'
import { createHostAccountRecovery } from '../installation/account-recovery-turn-feed'
import { createHostAutomaticSwitchAdapters } from '../installation/automatic-switch-host-adapters'
import {
  usageLimitAccountSources,
  withSavedAccounts
} from '../installation/usage-limit-account-usage'
import type { AccountPaneMoves } from './account-pane-moves'
import { automaticSwitchTerminals } from './automatic-switch-terminals'

export type AutomaticSwitch = ReturnType<typeof createAutomaticSwitch>

/** Everything that moves work off an account at its limit: each provider's adapter, the pane mover,
 *  and what is known of the accounts and their cooldowns. */
export function createAutomaticSwitch(
  deps: AgentUsageLimitsDeps,
  moves: AccountPaneMoves,
  onDisabled: (provider?: AutomaticSwitchProvider) => void
) {
  const { host, chatHost, commands } = deps
  const settings = (): AccountSwitchSettings => host.requireStore().getSettings()
  const agyHost = watchAgyHost()
  const accountSources = withSavedAccounts(
    usageLimitAccountSources({
      rateLimits: () => host.accounts.usageRateLimits(),
      settings,
      shellEnvironment: () => hostShellEnvironment(true),
      shellEnvironmentRevision: hostShellEnvironmentRevision,
      claudeLaunchEnv: (value) => chatHost.structuredAgentLaunchEnv('claude', value)
    }),
    () => settings().antigravityChatAuth
  )
  const recovery = createHostAccountRecovery(
    settings,
    (provider) => chatHost.structuredAgentLaunchEnv(provider, settings()),
    host.accounts
  )
  const stateKey = (provider: AutomaticAccountSwitchProvider, now: number, extra = '') =>
    `${accountSources.accountWitness(provider)}:${recovery.activeCooldownKeys(provider, now).join(',')}${extra}`
  const paneMover = createPaneMover(deps, settings)
  host.requireStore().onSettingsChanged?.((updates) => {
    if (
      'activeClaudeManagedAccountId' in updates ||
      'activeClaudeManagedAccountIdsByRuntime' in updates
    ) {
      moves.claude.selectionEpoch += 1
    }
    clearDisabledTerminalSwitches(updates, (provider) => {
      onDisabled(provider)
      paneMover.clearHolderSnapshots(provider)
    })
    // A move remembered from before a pause must not act on a turn after it.
    if (updates.newWorkPausedAt) {
      onDisabled()
      paneMover.clearHolderSnapshots()
    }
  })
  const adapters = createHostAutomaticSwitchAdapters({
    settings,
    isAgyHost: agyHost.isHost,
    isAgyHostReady: agyHost.whenKnown,
    stateKey,
    launchAccountId: accountSources.launchAccountId,
    hostAccountSelection: (provider) => host.accounts.hostAccountSelection(provider),
    usageRateLimits: () => host.accounts.usageRateLimits(),
    hasRecoveredAfter: recovery.hasRecoveredAfter,
    structuredAgentLaunchEnv: (provider, value) =>
      chatHost.structuredAgentLaunchEnv(provider, value),
    launchHome: (record) => chatHost.structuredAccountHomes.resolveForRecord(record, 'identity'),
    hostLaunchHome: (provider) => chatHost.structuredAccountHomes.resolve(provider, 'read'),
    // A moved project's chat has no row, or one whose drive letter was reused.
    resolveWorkspacePath: async (id) =>
      wslMovedChatFolder(host.store, id) ??
      (await commands.resolveRuntimeFileTarget(`id:${id}`)).worktree.path,
    requireStore: () => host.requireStore(),
    onAntigravityAccountSwitched: (change) => moves.antigravity.move(change),
    terminalRuntime: automaticSwitchTerminals(deps, moves)
  })
  return {
    adapters,
    paneMover,
    accountSources,
    recovery,
    readCooldowns: (provider: AutomaticSwitchProvider, now: number) =>
      recovery.readCooldowns(provider, now)
  }
}

function createPaneMover(
  { host, window, events, agents, input, recovery, restarts, records }: AgentUsageLimitsDeps,
  settings: () => AccountSwitchSettings
) {
  return createUnsentTextPaneMover(input, (...held) => tellPaneHeld({ window, events }, ...held), {
    readTypedInputRevision: (ptyId) => records.terminalRunFacts.readTypedInputRevision(ptyId),
    paneRestartDispatchId: (paneKey) => recovery.paneRestartDispatchId(paneKey),
    capturePaneRestartWorker: (pane) => recovery.capturePaneRestartWorker(pane),
    // A moved terminal is sent its continue prompt, so a pause moves none.
    isSwitchingEnabled: (provider) =>
      isAutomaticSwitchingOn(settings(), provider) && !isNewWorkPaused(host.store?.getSettings?.()),
    continuesAfterUsageLimit: (provider) => continuesAfterUsageLimit(settings(), provider),
    phaseOf: (paneKey) => agents.agentTransitions.phaseOf(paneKey),
    restartRefusalBeforeStop: (pty) => restarts.paneRestartAdmission.refusalBeforeStop(pty),
    restartAgentPaneInPlace: (...restart) => restarts.restartAgentPaneInPlace(...restart)
  })
}

/** Whether Antigravity's host account is this computer's own. Inside WSL it is not; an environment
 *  that hides WSL is found out a moment later. */
function watchAgyHost() {
  let isHost =
    process.platform !== 'linux' ||
    !(process.env.WSL_DISTRO_NAME?.trim() || process.env.WSL_INTEROP?.trim())
  const known =
    process.platform === 'linux' && isHost
      ? isWslGuestProcessAsync().then((isWsl) => (isHost = !isWsl))
      : Promise.resolve(isHost)
  return { isHost: () => isHost, whenKnown: () => known }
}
