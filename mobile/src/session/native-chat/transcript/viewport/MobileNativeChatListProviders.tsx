import type { ReactNode } from 'react'
import type { NativeChatDirectiveBotCard } from '../../../../../../src/shared/native-chat/bot-cards/native-chat-bot-card-kind'
import { MobileBotCardSendContext, type MobileBotCardSend } from '../bot-cards/mobile-bot-card-host'
import { MobileMarkdownBotCardContext } from '../../../../components/markdown/blocks/mobile-markdown-bot-card-context'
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
  drawReplyCard,
  layoutKey,
  openSubagent,
  rowKeys,
  sendFromCard,
  workerReceipts,
  children
}: {
  disclosures: MobileNativeChatDisclosureStore
  drawReplyCard: (card: NativeChatDirectiveBotCard) => ReactNode
  layoutKey: string
  openSubagent: MobileNativeChatOpenSubagent | null
  rowKeys: MobileNativeChatRowKeys & { runPlacements: ReadonlyMap<string, string> }
  sendFromCard: MobileBotCardSend
  workerReceipts: ReadonlyMap<string, readonly MobileWorkerApproval[]> | null
  children: ReactNode
}): React.JSX.Element {
  return (
    <MobileNativeChatOpenSubagentContext.Provider value={openSubagent}>
      <MobileNativeChatDisclosureContext.Provider value={disclosures}>
        <MobileBotCardSendContext.Provider value={sendFromCard}>
          <MobileMarkdownBotCardContext.Provider value={drawReplyCard}>
            <MobileNativeChatScrollRootsBoundary
              {...{ rowKeys, layoutKey }}
              roots={disclosures.roots}
              runPlacements={rowKeys.runPlacements}
            >
              <MobileWorkerApprovalReceiptsContext value={workerReceipts}>
                {children}
              </MobileWorkerApprovalReceiptsContext>
            </MobileNativeChatScrollRootsBoundary>
          </MobileMarkdownBotCardContext.Provider>
        </MobileBotCardSendContext.Provider>
      </MobileNativeChatDisclosureContext.Provider>
    </MobileNativeChatOpenSubagentContext.Provider>
  )
}
