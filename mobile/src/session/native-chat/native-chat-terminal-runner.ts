import { useCallback, useLayoutEffect, useRef } from 'react'
import type { MobileSessionController } from '../use-mobile-session-controller'
import type { AgentSessionAccountKind } from '../../../../src/shared/agent-session/failures/agent-session-availability'
import { AGENT_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import { triggerError } from '../../platform/haptics/haptics'
import { requestHostSignIn } from './native-chat-host-sign-in'

/** A chat's "Run in terminal": a new terminal runs the command once its shell is ready. */
function nativeChatTerminalRunner(
  controller: Pick<MobileSessionController, 'handleCreateTerminal'>
): (command: string) => void {
  return (command) =>
    void controller.handleCreateTerminal(undefined, {
      startupCommand: command,
      startupCommandDelivery: 'shell-ready',
      terminalView: true
    })
}

type SignInController = Pick<
  MobileSessionController,
  | 'handleCreateTerminal'
  | 'client'
  | 'hostCapabilities'
  | 'worktreeId'
  | 'nativeChatController'
  | 'pendingSelectionRef'
  | 'activeSessionTabTypeRef'
  | 'setActiveSessionTabId'
  | 'fetchSessionTabs'
  | 'showToast'
>

export type NativeChatSignInRunner = (
  agent: string,
  account: AgentSessionAccountKind | undefined,
  command: string | null
) => void

/** The chat's Run in terminal and Sign in for its notice rows. */
export function nativeChatTerminalActions(controller: SignInController): {
  onRunInTerminal: (command: string) => void
  onSignIn: NativeChatSignInRunner
} {
  return {
    onRunInTerminal: nativeChatTerminalRunner(controller),
    onSignIn: nativeChatSignInRunner(controller)
  }
}

/** A stable Sign in bound to the chat's agent: rows read it through context, and the route's
 *  callback changes every render. */
export function useAgentBoundSignIn(
  onSignIn: NativeChatSignInRunner | undefined,
  agent: string
): (account: AgentSessionAccountKind | undefined, command: string | null) => void {
  const ref = useRef(onSignIn)
  useLayoutEffect(() => {
    ref.current = onSignIn
  }, [onSignIn])
  return useCallback(
    (account: AgentSessionAccountKind | undefined, command: string | null) =>
      ref.current?.(agent, account, command),
    [agent]
  )
}

/** A chat's Sign in: the host runs the agent's own login as its chat would, in a pane it owns and
 *  this phone then shows; hosts that can't get the typed login command instead. */
function nativeChatSignInRunner(controller: SignInController): NativeChatSignInRunner {
  const typeCommand = nativeChatTerminalRunner(controller)
  return (agent, account, command) => {
    const { client } = controller
    if (!client || !controller.hostCapabilities?.includes(AGENT_SIGN_IN_RUNTIME_CAPABILITY)) {
      if (command) {
        typeCommand(command)
      }
      return
    }
    void requestHostSignIn(client, { worktreeId: controller.worktreeId, agent, account }).then(
      (signIn) => {
        if (signIn.outcome === 'terminal') {
          if (command) {
            typeCommand(command)
          }
          return
        }
        if (signIn.outcome === 'failed') {
          triggerError()
          controller.showToast(signIn.message, 2400)
          return
        }
        const tabId = `${signIn.tabId}::${signIn.leafId}`
        controller.nativeChatController.setTabView(tabId, 'terminal')
        controller.pendingSelectionRef.current = { kind: 'tab', tabId }
        controller.activeSessionTabTypeRef.current = 'terminal'
        controller.setActiveSessionTabId(tabId)
        void controller.fetchSessionTabs()
      }
    )
  }
}
