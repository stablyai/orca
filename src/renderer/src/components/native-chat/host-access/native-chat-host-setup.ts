import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useManagedAccountSignIn } from './native-chat-managed-account-sign-in'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  useAppStoreWithHostStatuses,
  useRuntimeHostStatusSelector
} from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { readAgentInventoryForTarget } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { runtimeHostPlatform } from '@/runtime/hosted-terminals/identity/pty-owner-machine-platform'
import {
  agentSessionInstallCommand,
  agentSessionSignInCommand,
  agentSessionSignInDisplayCommand,
  customAgentSignInCommand
} from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { formatCustomAcpArgsText } from '#shared/acp/custom-acp-agents'
import { readHostSettings } from '@/components/settings/host-scope/host-settings-read'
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
  launchedManagedSignInAccountId,
  activeSignInAccountLabel
} from './native-chat-sign-in-account'
import {
  nativeChatSignInRunsInWsl,
  useNativeChatTerminalSignIn
} from './native-chat-terminal-sign-in'
import { useKeptSignIn, useSavedAccountChat } from './use-native-chat-failed-turn-setup'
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
  /** The chat's agent has background work, so Orca keeps it even after its CLI is updated. */
  backgroundWork?: boolean
  /** The chat's host, so setup links open Settings on it. */
  host?: RuntimeClientTarget
  keptRow?: { sessionId: string; itemId: string }
  /** Rows whose failure no later successful turn resolved; absent when the transcript is unknown. */
  unresolvedFailureRows?: ReadonlySet<string>
  /** The composer's notice shows Sign in, so transcript rows only say what wasn't sent. */
  signInInComposer?: boolean
  /** The saved account this chat's sign-in targets, when known. */
  signInAccountLabel?: string
  /** On a failed turn's row, the selection when that turn ran on another account: a person's next message uses it. */
  nextAccountLabel?: string
  /** A chat on this computer whose turns can run on saved accounts; a failed turn's row signs in its own. */
  savedAccountChat?: {
    agent: 'claude' | 'codex'
    sessionId: string
    failure: unknown
    failureRows: number
    /** Signs in Claude's own login while `signIn` targets a saved account; null where no terminal can. */
    systemSignIn?: NativeChatSignIn | null
  }
  /** True when this chat's latest automatic-switch note moved it to `signInAccountLabel`. */
  switchedToSignInAccount?: boolean
  /** Host display name so a not-signed-in notice says which host's login was checked. */
  hostLabel?: string
}

export const NativeChatHostSetupContext = createContext<NativeChatHostSetup | null>(null)

export function useNativeChatHostSetupView(): NativeChatHostSetup | null {
  return useContext(NativeChatHostSetupContext)
}

export type NativeChatHostSetupInput = {
  agent: string
  sessionId: string
  target: RuntimeClientTarget
  worktreeId: string | null
  groupId?: string
  account: AgentSessionAccountKind | undefined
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
  accountId: string | null,
  signInFailureRows: number
): { signIn: NativeChatSignIn | null; systemSignIn?: NativeChatSignIn | null } {
  const managedProvider = input.agent === 'codex' ? 'codex' : 'claude'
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
    const hostShell =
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
    // The host's shell setting can name a Windows shell while the workspace's terminals run in WSL.
    return hostShell !== 'posix' &&
      !isTuiAgent(input.agent) &&
      input.worktreeId !== null &&
      nativeChatSignInRunsInWsl(s, statuses, input.target, input.worktreeId)
      ? 'posix'
      : hostShell
  })
  // agy signs in from Orca, so its terminal command (`system`) never runs from here.
  const antigravity = useNativeChatAgySignIn(
    input.agent,
    input.account,
    input.target,
    input.failure,
    signInFailureRows
  )
  const localCustomLoginTokens = useAppStoreKey('settings', (settings) => {
    if (input.target.kind !== 'local' || isTuiAgent(input.agent)) {
      return null
    }
    const custom = settings?.customAcpAgents?.find((entry) => entry.id === input.agent)
    return custom?.loginCommand?.length ? custom.loginCommand : null
  })
  const remoteEnvironmentId =
    input.target.kind === 'environment' && !isTuiAgent(input.agent)
      ? input.target.environmentId
      : null
  const remoteHostContactKey = useRuntimeHostStatusSelector(remoteEnvironmentId, (entry) => {
    const verified = lastVerifiedRuntimeStatus(entry)
    return `${entry?.connectionGeneration ?? 0}:${entry?.hostContactEpoch ?? 0}:${verified?.runtimeId ?? ''}`
  })
  const [remoteCustomLogin, setRemoteCustomLogin] = useState<{
    key: string
    tokens: string[] | null
  } | null>(null)
  const remoteLoginKey = remoteEnvironmentId ? `${remoteEnvironmentId}:${input.agent}` : null
  useEffect(() => {
    if (!remoteEnvironmentId || !remoteLoginKey) {
      return
    }
    let cancelled = false
    const read = readHostSettings(remoteEnvironmentId)
    void read.result
      .then(({ settings }) => {
        if (cancelled) {
          return
        }
        const custom = settings.customAcpAgents?.find((entry) => entry.id === input.agent)
        const nextTokens = custom?.loginCommand?.length ? custom.loginCommand : null
        setRemoteCustomLogin({ key: remoteLoginKey, tokens: nextTokens })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
      read.release()
    }
  }, [input.agent, remoteEnvironmentId, remoteLoginKey, remoteHostContactKey])
  const customLoginTokens =
    input.target.kind === 'local'
      ? localCustomLoginTokens
      : remoteCustomLogin?.key === remoteLoginKey
        ? remoteCustomLogin.tokens
        : null
  const customLoginCommand = customAgentSignInCommand(customLoginTokens, shell)
  const customLoginDisplayCommand = customLoginTokens
    ? formatCustomAcpArgsText(customLoginTokens)
    : null
  // Why local only: a remote host's Command setting lives in that host's settings.
  const commandOverride = useAppStoreKey('settings', (settings) =>
    input.target.kind === 'local' && isTuiAgent(input.agent)
      ? settings?.agentCmdOverrides?.[input.agent]
      : undefined
  )
  const signInOptions = {
    // The saved account signs in by itself, leaving the terminal to rows that ran on the system login.
    account: accountId ? 'system' : input.account,
    remote: input.target.kind !== 'local',
    shell,
    commandOverride,
    platform: input.target.kind === 'local' ? getRendererAppPlatform() : undefined
  }
  const command = agentSessionSignInCommand(input.agent, signInOptions) ?? customLoginCommand
  const displayCommand =
    agentSessionSignInDisplayCommand(input.agent, signInOptions) ?? customLoginDisplayCommand
  const viaTerminal = useNativeChatTerminalSignIn(input, terminal, command, displayCommand)
  // A managed account owns sign-in: a terminal login after it succeeds would sign in another account.
  return accountId
    ? { signIn: managed, ...(input.agent === 'claude' ? { systemSignIn: viaTerminal } : {}) }
    : { signIn: antigravity ?? viaTerminal }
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
  const { kept, saved, itemId } = useKeptSignIn(input)
  const accountId = useAppStoreKey('settings', (settings) =>
    kept
      ? launchedManagedSignInAccountId(settings, 'claude', saved ?? null)
      : activeManagedSignInAccountId(settings, input)
  )
  const rawSignInAccountLabel = useAppStore((s) => activeSignInAccountLabel(s, input, accountId))
  const hostLabel = useAppStore((s) =>
    input.hasSignInNotice ? nativeChatSignInHostLabel(s, input.target, t) : null
  )
  // One terminal for both, so a double press across them can't open two.
  const terminal = useNativeChatHostCommandTerminal(input)
  const signInFailureRows = input.startFailures.filter((fact) =>
    isNativeChatSignInFailureKind(fact.kind)
  ).length
  const signIns = useNativeChatSignIn(input, terminal, accountId, signInFailureRows)
  const signIn = kept && !accountId ? null : signIns.signIn
  const savedAccountChat = useSavedAccountChat(input, signInFailureRows, signIns.systemSignIn)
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
      ...(itemId ? { keptRow: { sessionId: input.sessionId, itemId } } : {}),
      unresolvedFailureRows,
      ...(signInAccountLabel ? { signInAccountLabel } : {}),
      ...(savedAccountChat ? { savedAccountChat } : {}),
      ...(switchedToSignInAccount ? { switchedToSignInAccount } : {}),
      ...(hostLabel ? { hostLabel } : {})
    }),
    [
      signIn,
      install,
      update,
      input.target,
      input.sessionId,
      itemId,
      unresolvedFailureRows,
      signInAccountLabel,
      savedAccountChat,
      switchedToSignInAccount,
      hostLabel
    ]
  )
}
