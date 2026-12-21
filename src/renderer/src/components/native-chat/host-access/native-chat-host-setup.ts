import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { useManagedAccountSignIn } from './native-chat-managed-account-sign-in'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { readAgentInventoryForTarget } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { runtimeHostPlatform } from '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform'
import {
  agentSessionInstallCommand,
  agentSessionSignInCommand,
  agentSessionSignInDisplayCommand
} from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionSetupFailureKind } from '../../../../../shared/agent-session/failures/agent-session-visible-failures'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { resolveHostAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { readLocalGitBashAvailability } from '@/runtime/hosts/capabilities/local-git-bash-availability'
import {
  useNativeChatHostCommandTerminal,
  type NativeChatHostCommandTerminal
} from './native-chat-host-command-terminal'
import type { AgentCliUpdateView } from '@/components/agent-cli-update/use-agent-cli-update'
import { useNativeChatCliUpdate } from './native-chat-cli-update'
import { useNativeChatAgySignIn } from './native-chat-agy-sign-in'
import { useNativeChatUnresolvedFailureRows } from './use-native-chat-unresolved-failure-rows'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { didLatestAutomaticSwitchMoveTo } from '../../../../../shared/agent-session/journal/automatic-switch-note'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  activeManagedSignInAccountId,
  activeSignInAccountLabel,
  launchedManagedSignInAccountId
} from './native-chat-sign-in-account'
import { useNativeChatFailedTurnAccountId } from './use-native-chat-failed-turn-account'
import { useNativeChatTerminalSignIn } from './native-chat-terminal-sign-in'
import { nativeChatSignInHostLabel } from '../pane/ownership/use-structured-agent-session-host-label'

const SIGN_IN_FAILURE_KINDS: ReadonlySet<string> = new Set([
  'notSignedIn',
  'claudeAccountFolderMissing'
])

export function isNativeChatSignInFailureKind(
  kind: string | undefined,
  signIn?: NativeChatSignIn | null
): boolean {
  // The current no-model producer names /login; recheck this if another dialect adopts the kind.
  return (
    kind !== undefined &&
    (SIGN_IN_FAILURE_KINDS.has(kind) ||
      (kind === 'modelNotSelected' && Boolean(signIn?.loginCommand)))
  )
}

/** Failure kinds a host setup step can fix; rows check this before subscribing to the setup context. */
export const isNativeChatSetupFailureKind = isAgentSessionSetupFailureKind

/** Whether a later successful turn resolved the setup failure this row reports. */
export function isNativeChatFailureRowResolved(
  setup: NativeChatHostSetup | null,
  rowId: string | undefined
): boolean {
  return (
    rowId !== undefined &&
    setup?.unresolvedFailureRows !== undefined &&
    !setup.unresolvedFailureRows.has(rowId)
  )
}

export type NativeChatSignIn = {
  signingIn: boolean
  /** Signed in since this failure; nothing to press until the user sends again. */
  signedIn?: boolean
  signIn: () => void
  loginCommand?: string
}

type NativeChatInstall = {
  /** `recheck` after the installer opened: re-reads the host's agents instead of opening another. */
  phase: 'install' | 'recheck'
  busy: boolean
  run: () => void
}

export type NativeChatHostSetup = {
  signIn: NativeChatSignIn | null
  install: NativeChatInstall | null
  /** The user's own CLI update on the chat's host; null for agents Orca can't update. */
  update?: AgentCliUpdateView | null
  /** The chat's host, so setup links open Settings on it. */
  host?: RuntimeClientTarget
  /** Rows whose failure no later successful turn resolved; absent when the transcript is unknown. */
  unresolvedFailureRows?: ReadonlySet<string>
  /** The composer's notice shows Sign in, so transcript rows only say what wasn't sent. */
  signInInComposer?: boolean
  /** The saved account this chat's sign-in targets, when known. */
  signInAccountLabel?: string
  /** The selection, when the failed turn ran on another account: a person's next message uses it. */
  nextAccountLabel?: string
  /** True when this chat's latest automatic-switch note moved it to `signInAccountLabel`. */
  switchedToSignInAccount?: boolean
  /** Host display name so a not-signed-in notice says which host's login was checked. */
  hostLabel?: string
}

export const NativeChatHostSetupContext = createContext<NativeChatHostSetup | null>(null)

export function useNativeChatHostSetupView(): NativeChatHostSetup | null {
  return useContext(NativeChatHostSetupContext)
}

type NativeChatHostSetupInput = {
  agent: string
  sessionId: string
  target: RuntimeClientTarget
  worktreeId: string | null
  groupId?: string
  account: AgentSessionAccountKind | undefined
  /** The transcript line that reports the failure `account` came from. */
  failedItemId?: string
  /** True only when a sign-in notice can render; skips switch-note scans during normal turns. */
  hasSignInNotice?: boolean
  failure: unknown
  startFailures: readonly { kind: string }[]
  journalItems: readonly AgentJournalRenderItem[]
  /** After a recheck reads the host's agents, so the chat can retry what the install fixed. */
  onRechecked: () => void
}

function useNativeChatSignIn(
  input: NativeChatHostSetupInput,
  terminal: NativeChatHostCommandTerminal | null,
  accountId: string | null
): NativeChatSignIn | null {
  const managedProvider = input.agent === 'codex' ? 'codex' : 'claude'
  const signInFailureRows = input.startFailures.filter((fact) =>
    isNativeChatSignInFailureKind(fact.kind)
  ).length
  const managed = useManagedAccountSignIn(
    managedProvider,
    accountId,
    input.failure,
    signInFailureRows
  )
  const shell = useAppStoreWithHostStatuses((s, statuses) => {
    const status =
      input.target.kind === 'environment'
        ? lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, input.target.environmentId))
        : null
    const platform = input.target.kind === 'local' ? getRendererAppPlatform() : status?.hostPlatform
    if (!platform) {
      return null
    }
    return (
      resolveHostAgentStartupShell({
        platform,
        isRemote: input.target.kind !== 'local',
        hostTerminalWindowsShell:
          input.target.kind === 'local'
            ? s.settings?.terminalWindowsShell
            : status?.terminalWindowsShell,
        gitBashAvailable:
          input.target.kind === 'local' ? readLocalGitBashAvailability() : status?.gitBashAvailable
      }) ?? (platform === 'win32' ? null : 'posix')
    )
  })
  // agy signs in from Orca, so its terminal command (`system`) never runs from here.
  const antigravity = useNativeChatAgySignIn(
    input.agent,
    input.account,
    input.target,
    input.failure,
    signInFailureRows
  )
  // Why local only: a remote host's Command setting lives in that host's settings.
  const commandOverride = useAppStoreKey('settings', (settings) =>
    input.target.kind === 'local' && isTuiAgent(input.agent)
      ? settings?.agentCmdOverrides?.[input.agent]
      : undefined
  )
  const signInOptions = {
    account: input.account,
    remote: input.target.kind !== 'local',
    shell,
    commandOverride,
    platform: input.target.kind === 'local' ? getRendererAppPlatform() : undefined
  }
  const command = agentSessionSignInCommand(input.agent, signInOptions)
  const displayCommand = agentSessionSignInDisplayCommand(input.agent, signInOptions)
  const viaTerminal = useNativeChatTerminalSignIn(input, terminal, command, displayCommand)
  // A managed account owns sign-in: a terminal login after it succeeds would sign in another account.
  return accountId ? managed : (antigravity ?? viaTerminal)
}

function useNativeChatInstall(
  input: NativeChatHostSetupInput,
  terminal: NativeChatHostCommandTerminal | null
): NativeChatInstall | null {
  const { worktreeId, onRechecked } = input
  const environmentId = input.target.kind === 'environment' ? input.target.environmentId : null
  const command = agentSessionInstallCommand(
    input.agent,
    useAppStoreWithHostStatuses((_s, statuses) =>
      environmentId ? runtimeHostPlatform(statuses, environmentId) : getRendererAppPlatform()
    )
  )
  const [opened, setOpened] = useState(false)
  const [rechecking, setRechecking] = useState(false)
  const recheck = useCallback(() => {
    const state = useAppStore.getState()
    const reportFailure = () =>
      toast.error(
        translate(
          'components.native-chat.install.cliRecheckFailed',
          'Could not check installed agents on this host. Try again.'
        )
      )
    setRechecking(true)
    void (
      environmentId
        ? state.refreshRuntimeDetectedAgents(environmentId, worktreeId, { userInitiated: true })
        : state.refreshDetectedAgents(worktreeId, { wakeWslDistro: true, userInitiated: true })
    )
      .then(() => {
        // Refreshes can resolve with cached agents after failure; check their explicit outcome.
        const inventory = readAgentInventoryForTarget(
          useAppStore.getState(),
          environmentId
            ? { kind: 'runtime', environmentId, worktreeId }
            : { kind: 'local', worktreeId }
        )
        if (inventory.state === 'successful') {
          setOpened(false)
          onRechecked()
        } else {
          reportFailure()
        }
      })
      .catch(reportFailure)
      .finally(() => setRechecking(false))
  }, [environmentId, worktreeId, onRechecked])
  return useMemo(
    () =>
      command && terminal
        ? {
            phase: opened ? ('recheck' as const) : ('install' as const),
            busy: terminal.opening || rechecking,
            run: opened
              ? recheck
              : () => {
                  void terminal.open(command).then((didOpen) => {
                    if (didOpen) {
                      setOpened(true)
                    }
                  })
                }
          }
        : null,
    [command, terminal, opened, rechecking, recheck]
  )
}

/** Sign-in and install for a chat's own host; each is null where that host can't run it. */
export function useNativeChatHostSetup(input: NativeChatHostSetupInput): NativeChatHostSetup {
  // Why local only: the hidden sign-in runs on this device, and local chats run on its host.
  // Codex only when the failure names its managed account, as mobile's notice does.
  const t = useTranslate()
  const selectedAccountId = useAppStoreKey('settings', (settings) =>
    activeManagedSignInAccountId(settings, input)
  )
  const failedTurnAccountId = useNativeChatFailedTurnAccountId(input)
  const launchedAccountId = useAppStoreKey('settings', (settings) =>
    launchedManagedSignInAccountId(settings, input.agent, failedTurnAccountId)
  )
  // The next message relaunches on the selection, but the failure is the account that turn ran on.
  const accountId = launchedAccountId ?? selectedAccountId
  // Until the host says which account a turn's failure ran on, name none rather than the selection.
  const namedAccountId = input.failedItemId ? launchedAccountId : selectedAccountId
  const rawSignInAccountLabel = useAppStore((s) =>
    activeSignInAccountLabel(s, input, namedAccountId)
  )
  const nextAccountLabel = useAppStore((s) => {
    if (!launchedAccountId || launchedAccountId === selectedAccountId) {
      return undefined
    }
    return selectedAccountId
      ? activeSignInAccountLabel(s, input, selectedAccountId)
      : t('accounts.claude.systemDefault', 'System default')
  })
  const hostLabel = useAppStore((s) =>
    input.hasSignInNotice ? nativeChatSignInHostLabel(s, input.target, t) : null
  )
  // One terminal for both, so a double press across them can't open two.
  const terminal = useNativeChatHostCommandTerminal(input)
  const signIn = useNativeChatSignIn(input, terminal, accountId)
  // Antigravity vault labels only apply when agy's Google login serves this chat (`signIn !== null`).
  const signInAccountLabel =
    input.agent === 'antigravity' && signIn === null ? undefined : rawSignInAccountLabel
  const install = useNativeChatInstall(input, terminal)
  const update = useNativeChatCliUpdate(input.target, input.agent, input.onRechecked)
  const unresolvedFailureRows = useNativeChatUnresolvedFailureRows(input.journalItems)
  const rows = input.hasSignInNotice ? rowsBesideStreamedText(input.journalItems) : undefined
  const switchedToSignInAccount = useMemo(
    () => didLatestAutomaticSwitchMoveTo(rows, signInAccountLabel),
    [rows, signInAccountLabel]
  )
  return useMemo(
    () => ({
      signIn,
      install,
      update,
      host: input.target,
      unresolvedFailureRows,
      ...(signInAccountLabel ? { signInAccountLabel } : {}),
      ...(nextAccountLabel ? { nextAccountLabel } : {}),
      ...(switchedToSignInAccount ? { switchedToSignInAccount } : {}),
      ...(hostLabel ? { hostLabel } : {})
    }),
    [
      signIn,
      install,
      update,
      input.target,
      unresolvedFailureRows,
      signInAccountLabel,
      nextAccountLabel,
      switchedToSignInAccount,
      hostLabel
    ]
  )
}
