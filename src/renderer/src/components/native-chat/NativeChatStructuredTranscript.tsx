import {
  NativeChatWorkerApprovalTimeline,
  nativeChatWorkerApprovalParty
} from './worker-approvals/NativeChatWorkerApprovals'
import type { NativeChatStructuredViewProps } from './native-chat-view-types'
import { NativeChatOrcaStopContext } from './messages/notices/native-chat-orca-stop-context'
import type { ComponentProps, Ref } from 'react'
import { NativeChatSubagentTranscripts } from './subagents/NativeChatSubagentTranscripts'
import { NativeChatRowActionsProvider } from './messages/actions/NativeChatRowActionsProvider'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from './host-access/native-chat-host-setup'
import type { useNativeChatInterruptedContinuation } from './usage/NativeChatInterruptedContinue'
import type { useStructuredAgentSession } from './session/structured/use-structured-agent-session'
import type { NativeChatMessageListHandle } from './messages/actions/use-native-chat-reveal-latest'

export function NativeChatStructuredTranscript({
  pane,
  controller,
  chat,
  continuation,
  setup,
  forks,
  messageListRef,
  ...props
}: Omit<
  ComponentProps<typeof NativeChatSubagentTranscripts>,
  | 'ref'
  | 'journalItems'
  | 'journalSubmissions'
  | 'journalLatestTurn'
  | 'journalHostWork'
  | 'subagentRoster'
  | 'railOutline'
  | 'isWorking'
  | 'expandSignal'
  | 'workingStartedAt'
  | 'settledTurns'
  | 'turnActivity'
  | 'timedRows'
> & {
  pane: Omit<NativeChatStructuredViewProps, 'mode'>
  controller: ReturnType<typeof useStructuredAgentSession>
  chat: ComponentProps<typeof NativeChatRowActionsProvider>['chat']
  continuation: ReturnType<typeof useNativeChatInterruptedContinuation>['view']
  forks: ComponentProps<typeof NativeChatRowActionsProvider>['forks']
  setup: NativeChatHostSetup
  messageListRef: Ref<NativeChatMessageListHandle>
}): React.JSX.Element {
  return (
    <NativeChatRowActionsProvider pane={pane} chat={chat} forks={forks}>
      <NativeChatOrcaStopContext.Provider value={continuation}>
        <NativeChatHostSetupContext.Provider value={setup}>
          <NativeChatWorkerApprovalTimeline
            party={nativeChatWorkerApprovalParty(pane)}
            target={pane.target}
          >
            {(timedRows) => (
              <NativeChatSubagentTranscripts
                {...props}
                timedRows={timedRows}
                structuredAttachments
                key={`${controller.epoch}:${controller.contextClear.clears}`}
                ref={messageListRef}
                journalItems={controller.journalItems}
                journalSubmissions={controller.submissions}
                journalLatestTurn={controller.latestTurn}
                journalHostWork={controller.hostWork}
                subagentRoster={controller.subagentRoster}
                railOutline={controller.railOutline}
                isWorking={controller.isWorking}
                expandSignal={false}
                workingStartedAt={controller.workingStartedAt}
                settledTurns={controller.settledTurns}
                turnActivity={controller.turnActivity}
              />
            )}
          </NativeChatWorkerApprovalTimeline>
        </NativeChatHostSetupContext.Provider>
      </NativeChatOrcaStopContext.Provider>
    </NativeChatRowActionsProvider>
  )
}
