import type { ComponentProps, ReactNode } from 'react'
import { MobileBotCardContexts } from './bot-cards/MobileBotCardContexts'
import { MobileWorkerApprovalReceiptsContext } from './messages/MobileNativeChatWorkerApprovalReceipts'
import { MobileNativeChatWaitingOnYouContext } from './turn-state/mobile-native-chat-waiting-on-you'
import { MobileNativeChatDisclosureContext } from './viewport/mobile-native-chat-disclosure-store'
import { MobileNativeChatScrollRootsBoundary } from './viewport/MobileNativeChatScrollRootsBoundary'

export function MobileNativeChatTranscriptContext({
  disclosures,
  sessionId,
  fontScale,
  rowKeys,
  layoutKey,
  runPlacements,
  workerReceipts,
  waitingOnYou,
  typed,
  answering,
  children
}: Omit<ComponentProps<typeof MobileBotCardContexts>, 'children'> &
  Pick<
    ComponentProps<typeof MobileNativeChatScrollRootsBoundary>,
    'rowKeys' | 'layoutKey' | 'runPlacements'
  > & {
    disclosures: NonNullable<
      ComponentProps<typeof MobileNativeChatDisclosureContext.Provider>['value']
    >
    workerReceipts: ComponentProps<typeof MobileWorkerApprovalReceiptsContext>['value']
    waitingOnYou: ComponentProps<typeof MobileNativeChatWaitingOnYouContext>['value']
    children: ReactNode
  }) {
  return (
    <MobileNativeChatDisclosureContext.Provider value={disclosures}>
      <MobileBotCardContexts {...{ typed, sessionId, fontScale, answering }}>
        <MobileNativeChatScrollRootsBoundary
          {...{ rowKeys, layoutKey, roots: disclosures.roots }}
          runPlacements={runPlacements}
        >
          <MobileWorkerApprovalReceiptsContext value={workerReceipts}>
            <MobileNativeChatWaitingOnYouContext value={waitingOnYou}>
              {children}
            </MobileNativeChatWaitingOnYouContext>
          </MobileWorkerApprovalReceiptsContext>
        </MobileNativeChatScrollRootsBoundary>
      </MobileBotCardContexts>
    </MobileNativeChatDisclosureContext.Provider>
  )
}
