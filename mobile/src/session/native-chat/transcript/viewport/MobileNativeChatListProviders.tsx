import type { ComponentProps, ReactNode } from 'react'
import { MobileBotCardContexts } from '../bot-cards/MobileBotCardContexts'
import {
  MobileNativeChatDisclosureContext,
  type MobileNativeChatDisclosureStore
} from './mobile-native-chat-disclosure-store'
import {
  MobileNativeChatOpenSubagentContext,
  type MobileNativeChatOpenSubagent
} from '../messages/mobile-native-chat-open-subagent'
import { MobileNativeChatScrollRootsBoundary } from './MobileNativeChatScrollRootsBoundary'
import { MobileWorkerApprovalReceiptsContext } from '../messages/MobileNativeChatWorkerApprovalReceipts'
import type { MobileWorkerApproval } from '../../input/prompts/use-mobile-worker-approvals'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'

/** The transcript's provider tree, in the order rows read it. */
export function MobileNativeChatListProviders({
  disclosures,
  layoutKey,
  openSubagent,
  rowKeys,
  workerReceipts,
  botCards,
  children
}: {
  disclosures: MobileNativeChatDisclosureStore
  layoutKey: string
  openSubagent: MobileNativeChatOpenSubagent | null
  rowKeys: MobileNativeChatRowKeys & { runPlacements: ReadonlyMap<string, string> }
  workerReceipts: ReadonlyMap<string, readonly MobileWorkerApproval[]> | null
  botCards: Omit<ComponentProps<typeof MobileBotCardContexts>, 'children'>
  children: ReactNode
}): React.JSX.Element {
  return (
    <MobileNativeChatOpenSubagentContext.Provider value={openSubagent}>
      <MobileNativeChatDisclosureContext.Provider value={disclosures}>
        <MobileBotCardContexts {...botCards}>
          <MobileNativeChatScrollRootsBoundary
            {...{ rowKeys, layoutKey }}
            roots={disclosures.roots}
            runPlacements={rowKeys.runPlacements}
          >
            <MobileWorkerApprovalReceiptsContext value={workerReceipts}>
              {children}
            </MobileWorkerApprovalReceiptsContext>
          </MobileNativeChatScrollRootsBoundary>
        </MobileBotCardContexts>
      </MobileNativeChatDisclosureContext.Provider>
    </MobileNativeChatOpenSubagentContext.Provider>
  )
}
