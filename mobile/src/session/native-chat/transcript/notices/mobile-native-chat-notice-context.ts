import type { AgentCliUpdateAgent } from '../../../../../../src/shared/agent-launch/installation/agent-cli-update'
import type { ChatAccountSignIn } from '../../../../accounts/sign-in/use-chat-account-sign-in'
import { createContext } from 'react'
import type { MobileStructuredInterruptedContinue } from '../../composer/delivery/use-mobile-structured-interrupted-continue'
import type { MobileNativeChatUsageLimit } from '../../status/use-mobile-native-chat-usage-limit'

/** What a notice row needs: the Orca host behind the chat (null when unnamed), the agent, and Continue for an Orca-stopped turn. */
export type MobileNativeChatNoticeView = {
  hostName: string | null
  agentName?: string
  continuation?: Pick<
    MobileStructuredInterruptedContinue,
    'continueAvailable' | 'offeredTurnItemId' | 'continueNow'
  >
  /** Opens a host terminal tab in the chat's workspace running `command`. */
  onRunInTerminal?: (command: string) => void
  /** The usage-limit row the person can act on; null when none can be. */
  usageLimit?: MobileNativeChatUsageLimit | null
  /** Opens the accounts of the host that runs this chat; absent when the phone can't reach them. */
  openAccounts?: () => void
  /** Signs the chat's managed account in again on its host; absent where the phone can't. */
  accountSignIn?: ChatAccountSignIn
  /** Opens the saved Antigravity accounts of the host running this usage-limited chat. */
  openAntigravityAccounts?: () => void
  /** Rows whose failure no later successful turn resolved; absent when the transcript is unknown. */
  unresolvedFailureRows?: ReadonlySet<string>
  /** Runs an agent CLI update on this chat's host, or gates the terminal fallback on connectivity. */
  cliUpdate?:
    | {
        kind: 'rpc'
        hostId: string
        online: boolean
        ready: boolean
        run: (agent: AgentCliUpdateAgent) => Promise<void>
      }
    | {
        kind: 'terminal'
        online: boolean
      }
}

export function mobileNativeChatNoticeView(args: {
  hostName: string | null
  agentName?: string
  onRunInTerminal: (command: string) => void
  usageLimit: MobileNativeChatUsageLimit | null | undefined
  unresolvedFailureRows: ReadonlySet<string> | undefined
  onOpenAccounts?: () => void
  accountSignIn?: ChatAccountSignIn
  continuation: MobileStructuredInterruptedContinue | null
  onClearSendError: () => void
}): MobileNativeChatNoticeView {
  const { continuation } = args
  return {
    hostName: args.hostName,
    ...(args.agentName ? { agentName: args.agentName } : {}),
    onRunInTerminal: args.onRunInTerminal,
    usageLimit: args.usageLimit,
    unresolvedFailureRows: args.unresolvedFailureRows,
    ...(args.onOpenAccounts ? { openAccounts: args.onOpenAccounts } : {}),
    ...(args.accountSignIn ? { accountSignIn: args.accountSignIn } : {}),
    ...(continuation
      ? {
          continuation: {
            ...continuation,
            // A Continue tap is the person's newer action, so it clears the composer's error.
            continueNow: () => {
              args.onClearSendError()
              continuation.continueNow()
            }
          }
        }
      : {})
  }
}

export const MobileNativeChatNoticeContext = createContext<MobileNativeChatNoticeView>({
  hostName: null
})

/** Opens the chat a "Forked from" divider names; absent where the view cannot open chats. */
export const MobileNativeChatForkedFromContext = createContext<
  ((sourceSessionId: string) => void) | undefined
>(undefined)
