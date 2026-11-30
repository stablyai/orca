import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { readAgentInventoryForTarget } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { runtimeHostPlatform } from '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform'
import { agentSessionInstallCommand } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentSessionSetupFailureKind } from '../../../../../shared/agent-session/failures/agent-session-visible-failures'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { isNativeChatSignInFailureKind as isSignInFailureKind } from '../../../../../shared/native-chat/sign-in/native-chat-sign-in-state'
import {
  useNativeChatHostCommandTerminal,
  type NativeChatHostCommandTerminal
} from './native-chat-host-command-terminal'
import type { AgentCliUpdateView } from '@/components/agent-cli-update/use-agent-cli-update'
import { useNativeChatCliUpdate } from './native-chat-cli-update'
import { openAgentSettingsAction } from '@/components/settings/navigation/open-agent-settings'
import { useNativeChatUnresolvedFailureRows } from './use-native-chat-unresolved-failure-rows'
import { useNativeChatSignInAction } from './use-native-chat-sign-in-action'
import type {
  NativeChatSignInOwner,
  NativeChatSignInVisibilityStore
} from './native-chat-sign-in-visibility'

/** Failure kinds a host sign-in step can fix (re-exported for shared and renderer callers). */
export function isNativeChatSignInFailureKind(
  kind: string | undefined,
  signIn?: Pick<NativeChatSignIn, 'loginCommand'> | null
): boolean {
  return isSignInFailureKind(kind, Boolean(signIn?.loginCommand))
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
  /** PR 3a neutral path: true once the user launched a sign-in flow without affirmative confirmation. */
  unconfirmed?: boolean
  /** Monotonic counter incremented when launching sign-in explicitly fails (live-region trigger). */
  attemptFailedEventId?: number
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
  update?: AgentCliUpdateView | null
  host?: RuntimeClientTarget
  unresolvedFailureRows?: ReadonlySet<string>
  signInInComposer?: boolean
  signInVisibility?: NativeChatSignInVisibilityStore
  signInOwner?: NativeChatSignInOwner
  signInOwnerKey?: string | null
  onInlineSignInFocus?: (surfaceKey: string, target: EventTarget | null) => void
  onExternalSignInHandoff?: () => void
}

export const NativeChatHostSetupContext = createContext<NativeChatHostSetup | null>(null)

export function useNativeChatHostSetupView(): NativeChatHostSetup | null {
  return useContext(NativeChatHostSetupContext)
}

/** The one action that fixes `kind` on the chat's host, shared by notices and transcript rows. */
export function nativeChatSetupAction(
  kind: string | undefined,
  setup: NativeChatHostSetup | null | undefined,
  t: Translate = translate
): { label: string; primary: true; disabled: boolean; onClick: () => void } | undefined {
  const signIn = setup?.signIn
  if (signIn && isNativeChatSignInFailureKind(kind, signIn)) {
    return {
      label: signIn.signingIn
        ? t('components.native-chat.claudeSignIn.signingIn', 'Signing in…')
        : t('accounts.claude.signIn', 'Sign in'),
      primary: true,
      disabled: signIn.signingIn,
      onClick: signIn.signIn
    }
  }
  const install = setup?.install
  if (install && kind === 'cliMissing') {
    return {
      label:
        install.phase === 'install'
          ? t('components.native-chat.install.cliInstall', 'Install')
          : t('components.native-chat.install.cliRecheck', 'Check again'),
      primary: true,
      disabled: install.busy,
      onClick: install.run
    }
  }
  if (kind === 'agentCommandNotRunnable') {
    return { ...openAgentSettingsAction(setup?.host, t), primary: true }
  }
  return undefined
}

type NativeChatHostSetupInput = {
  agent: string
  target: RuntimeClientTarget
  worktreeId: string | null
  groupId?: string
  account: AgentSessionAccountKind | undefined
  failure: unknown
  startFailures: readonly { kind: string }[]
  journalItems: readonly AgentJournalRenderItem[]
  refusalResetKey?: string
  onExternalSignInHandoff?: () => void
  onRechecked: () => void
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
                    if (didOpen !== null) {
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
  const terminal = useNativeChatHostCommandTerminal(input)
  const signIn = useNativeChatSignInAction(input, terminal)
  const install = useNativeChatInstall(input, terminal)
  const update = useNativeChatCliUpdate(input.target, input.agent, input.onRechecked)
  const { target, onExternalSignInHandoff } = input
  const unresolvedFailureRows = useNativeChatUnresolvedFailureRows(input.journalItems)
  return useMemo(
    () => ({
      signIn,
      install,
      update,
      host: target,
      unresolvedFailureRows,
      onExternalSignInHandoff
    }),
    [signIn, install, update, target, unresolvedFailureRows, onExternalSignInHandoff]
  )
}
