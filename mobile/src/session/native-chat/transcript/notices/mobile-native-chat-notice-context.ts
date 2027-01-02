import type { AgentCliUpdateAgent } from '#shared/agent-launch/installation/agent-cli-update'
import type { ChatAccountSignIn } from '../../../../accounts/sign-in/use-chat-account-sign-in'
import { createContext } from 'react'
import type { useOwnModelCli } from '../../input/session-options/use-mobile-model-cli-update'
import type { MobileStructuredInterruptedContinue } from '../../composer/delivery/use-mobile-structured-interrupted-continue'
import type { MobileNativeChatUsageLimit } from '../../status/use-mobile-native-chat-usage-limit'

/** What a notice row needs: the Orca host behind the chat (null when unnamed), the agent, and Continue for an Orca-stopped turn. */
export type MobileNativeChatNoticeView = {
  hostName: string | null
  /** Raw agent id for built-in setup/sign-in lookups; never a custom agent's display name. */
  agent?: string
  agentName?: string
  /** A group room has no /clear, so some notices say another way out there. */
  view?: 'chat' | 'group'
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
  /** Opens the workspace's agent history to pick what another agent continues; absent where it can't. */
  openHandoff?: () => void
  /** Shows a short message over the chat; absent where the view has no toast. */
  toast?: (message: string) => void
  /** Rows whose failure no later successful turn resolved; absent when the transcript is unknown. */
  unresolvedFailureRows?: ReadonlySet<string>
  /** The chat's agent has background work, so Orca keeps it even after its CLI is updated. */
  backgroundWork?: boolean
  /** The connection a refused model's card asks about the agent's CLI; absent where the chat has none. */
  modelCli?: Parameters<typeof useOwnModelCli>[2]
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

export const MobileNativeChatNoticeContext = createContext<MobileNativeChatNoticeView>({
  hostName: null
})

/** Opens the chat a "Forked from" divider names; absent where the view cannot open chats. */
export const MobileNativeChatForkedFromContext = createContext<
  ((sourceSessionId: string) => void) | undefined
>(undefined)
