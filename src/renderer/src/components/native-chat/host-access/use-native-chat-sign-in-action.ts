import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import {
  agentSessionSignInCommand,
  agentSessionSignInEnv
} from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { resolveHostAgentStartupShell } from '../../../../../shared/shell/launch/windows-terminal-shell'
import { isNativeChatSignInFailureKind } from '../../../../../shared/native-chat/sign-in/native-chat-sign-in-state'
import { useManagedClaudeSignIn } from './native-chat-managed-claude-sign-in'
import { useNativeChatAgySignIn } from './native-chat-agy-sign-in'
import type { NativeChatHostCommandTerminal } from './native-chat-host-command-terminal'
import type { NativeChatSignIn } from './native-chat-host-setup'

export function useNativeChatSignInAction(
  input: {
    agent: string
    target: RuntimeClientTarget
    account: AgentSessionAccountKind | undefined
    failure: unknown
    startFailures: readonly { kind: string }[]
    refusalResetKey?: string
    onExternalSignInHandoff?: () => void
  },
  terminal: NativeChatHostCommandTerminal | null
): NativeChatSignIn | null {
  const { agent, refusalResetKey = '', onExternalSignInHandoff } = input
  const [attemptState, setAttemptState] = useState<{
    resetKey: string
    unconfirmed: boolean
    terminalTabId: string | null
    failedEventId: number
  }>({ resetKey: refusalResetKey, unconfirmed: false, terminalTabId: null, failedEventId: 0 })
  if (attemptState.resetKey !== refusalResetKey) {
    setAttemptState({
      resetKey: refusalResetKey,
      unconfirmed: false,
      terminalTabId: null,
      failedEventId: attemptState.failedEventId
    })
  }
  // Guard synchronously against the render where refusalResetKey advances (C2-F3) so ALL agents
  // (managed, antigravity, viaTerminal) immediately emit unconfirmed: false and announce refused retries.
  const isUnconfirmed = attemptState.resetKey === refusalResetKey && attemptState.unconfirmed
  const resetKeyRef = useRef(refusalResetKey)
  const openingRef = useRef(false)
  useLayoutEffect(() => {
    resetKeyRef.current = refusalResetKey
  }, [refusalResetKey])

  const accountId = useAppStore((s) =>
    agent === 'claude' && input.target.kind === 'local' && input.account !== 'system'
      ? (s.settings?.activeClaudeManagedAccountIdsByRuntime?.host ??
        s.settings?.activeClaudeManagedAccountId ??
        null)
      : null
  )
  const rawManaged = useManagedClaudeSignIn(
    accountId,
    input.failure,
    input.startFailures.filter((fact) => isNativeChatSignInFailureKind(fact.kind)).length
  )
  // Track rising edge of rawManaged.signedIn strictly within the current refusalResetKey so a new
  // queue/launch refusal always resets `unconfirmed` back to `signedOut` (F6a).
  const [prevManagedSignedIn, setPrevManagedSignedIn] = useState(Boolean(rawManaged?.signedIn))
  const currentManagedSignedIn = Boolean(rawManaged?.signedIn)
  if (currentManagedSignedIn !== prevManagedSignedIn) {
    setPrevManagedSignedIn(currentManagedSignedIn)
    if (currentManagedSignedIn && attemptState.resetKey === refusalResetKey) {
      setAttemptState((prev) =>
        prev.resetKey === refusalResetKey && !prev.unconfirmed
          ? { ...prev, unconfirmed: true }
          : prev
      )
    }
  }
  // PR 3a neutral path (C1 condition 1): preserve the Claude sign-in action but NEVER emit `signedIn: true`.
  const managed = useMemo<NativeChatSignIn | null>(() => {
    if (!rawManaged) {
      return null
    }
    return {
      signingIn: rawManaged.signingIn,
      unconfirmed: isUnconfirmed,
      attemptFailedEventId: attemptState.failedEventId,
      signIn: () => {
        onExternalSignInHandoff?.()
        setAttemptState((prev) => ({ ...prev, resetKey: resetKeyRef.current, unconfirmed: true }))
        rawManaged.signIn()
      }
    }
  }, [rawManaged, isUnconfirmed, attemptState.failedEventId, onExternalSignInHandoff])

  const shell = useAppStoreWithHostStatuses((s, statuses) => {
    const status =
      input.target.kind === 'environment'
        ? lastVerifiedRuntimeStatus(statuses.get(input.target.environmentId))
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
            : status?.terminalWindowsShell
      }) ?? (platform === 'win32' ? null : 'posix')
    )
  })
  const rawAntigravity = useNativeChatAgySignIn(agent, input.account, input.target)
  const antigravity = useMemo<NativeChatSignIn | null>(() => {
    if (!rawAntigravity) {
      return null
    }
    return {
      signingIn: rawAntigravity.signingIn,
      unconfirmed: isUnconfirmed,
      attemptFailedEventId: attemptState.failedEventId,
      signIn: () => {
        onExternalSignInHandoff?.()
        setAttemptState((prev) => ({ ...prev, resetKey: resetKeyRef.current, unconfirmed: true }))
        rawAntigravity.signIn()
      }
    }
  }, [rawAntigravity, isUnconfirmed, attemptState.failedEventId, onExternalSignInHandoff])

  const command = agentSessionSignInCommand(agent, {
    account: input.account,
    remote: input.target.kind !== 'local',
    shell
  })
  const terminalTabId =
    attemptState.resetKey === refusalResetKey ? attemptState.terminalTabId : null
  const viaTerminal = useMemo<NativeChatSignIn | null>(() => {
    if (!command || !terminal) {
      return null
    }
    return {
      signingIn: terminal.opening,
      unconfirmed: isUnconfirmed,
      attemptFailedEventId: attemptState.failedEventId,
      loginCommand: command,
      signIn: () => {
        if (openingRef.current || terminal.opening) {
          return
        }
        onExternalSignInHandoff?.()
        if (terminalTabId && terminal.show(terminalTabId)) {
          setAttemptState((prev) => ({
            ...prev,
            resetKey: resetKeyRef.current,
            unconfirmed: true
          }))
          return
        }
        const capturedResetKey = resetKeyRef.current
        openingRef.current = true
        void terminal
          .open(command, agentSessionSignInEnv(agent))
          .then((opened) => {
            if (resetKeyRef.current !== capturedResetKey) {
              return
            }
            if (opened) {
              setAttemptState((prev) => ({
                ...prev,
                resetKey: capturedResetKey,
                unconfirmed: true,
                terminalTabId: opened.tabId
              }))
            } else {
              setAttemptState((prev) => ({
                ...prev,
                resetKey: capturedResetKey,
                terminalTabId: null,
                failedEventId: prev.failedEventId + 1
              }))
            }
          })
          .finally(() => {
            openingRef.current = false
          })
      }
    }
  }, [
    agent,
    command,
    terminal,
    terminalTabId,
    isUnconfirmed,
    attemptState.failedEventId,
    onExternalSignInHandoff
  ])

  return accountId ? managed : (antigravity ?? viaTerminal)
}
