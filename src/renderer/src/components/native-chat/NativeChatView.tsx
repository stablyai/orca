import { BotChatRoom } from '../bots/use-bot-chat-composer-room'
import { useFactoryWorkerChatStore } from '@/lib/factory-workers/factory-worker-chat-store'
import { NativeChatSessionGate } from './host-access/NativeChatSessionGate'
import type { NativeChatPaneResolution } from './pane/routing/native-chat-pane-resolution'
import { NativeChatStructuredSession } from './NativeChatStructuredSession'
import { NativeChatResolvedView } from './NativeChatResolvedView'
import { useNativeChatStatusEntry } from './session/status/use-native-chat-status-entry'
import type { NativeChatViewProps } from './native-chat-view-types'
import { NativeChatPaneFileDropSurface } from './attachments/intake/NativeChatPaneFileDropSurface'
import { NativeChatTabTranscriptScope } from './native-chat-transcript-scope'
import { NativeChatWorkersProvider } from './native-chat-workers-context'

export type { NativeChatViewProps } from './native-chat-view-types'

export default function NativeChatView(props: NativeChatViewProps): React.JSX.Element {
  return (
    <NativeChatPaneFileDropSurface className="relative flex h-full min-h-0 min-w-0 w-full">
      {props.mode === 'structured' ? (
        <NativeChatTabTranscriptScope
          tabId={props.tabId}
          isVisible={props.isVisible}
          sessionId={props.sessionId}
          target={props.target}
        >
          <NativeChatWorkersProvider
            target={props.target}
            sessionId={props.sessionId}
            visible={props.isVisible}
          >
            <BotChatRoom tabId={props.tabId} sessionId={props.sessionId}>
              <NativeChatStructuredSession {...props} />
            </BotChatRoom>
          </NativeChatWorkersProvider>
        </NativeChatTabTranscriptScope>
      ) : (
        <NativeChatBridgeView {...props} />
      )}
    </NativeChatPaneFileDropSurface>
  )
}

function NativeChatBridgeView({
  terminalTabId,
  isVisible,
  isFocusedGroup,
  paneKey: preferredPaneKey,
  targetPtyId = null,
  launchAgent,
  resolvedAgent,
  ownsTabWideLaunchDraft,
  onSwitchToTerminal,
  readTerminalDraft,
  contextMenuActions
}: Exclude<NativeChatViewProps, { mode: 'structured' }>): React.JSX.Element {
  const { entry: agentStatusEntry, paneKey } = useNativeChatStatusEntry(
    terminalTabId,
    preferredPaneKey
  )
  const factoryWorker = useFactoryWorkerChatStore((state) =>
    targetPtyId ? state.panesByPtyId[targetPtyId] : undefined
  )
  const renderResolved = (resolution: NativeChatPaneResolution): React.JSX.Element => (
    <NativeChatTabTranscriptScope
      sessionId={resolution.sessionId}
      tabId={terminalTabId}
      isVisible={isVisible}
    >
      <NativeChatResolvedView
        paneKey={resolution.paneKey}
        agent={resolution.agent}
        sessionId={resolution.sessionId}
        transcriptPath={resolution.transcriptPath}
        isVisible={isVisible}
        isFocusedGroup={isFocusedGroup}
        targetPtyId={targetPtyId}
        terminalTabId={terminalTabId}
        ownsTabWideLaunchDraft={ownsTabWideLaunchDraft}
        onSwitchToTerminal={onSwitchToTerminal}
        readTerminalDraft={readTerminalDraft}
        contextMenuActions={contextMenuActions}
      />
    </NativeChatTabTranscriptScope>
  )
  // Core vouches for the session, so the hook-status gate (which a herdr pane never passes) is skipped.
  if (factoryWorker) {
    return renderResolved({
      paneKey,
      agent: factoryWorker.agent,
      sessionId: factoryWorker.sessionId,
      transcriptPath: null,
      ptyId: targetPtyId
    })
  }
  return (
    <NativeChatSessionGate
      paneKey={paneKey}
      launchAgent={launchAgent}
      resolvedAgent={resolvedAgent}
      agentStatusEntry={agentStatusEntry}
      ptyId={targetPtyId}
    >
      {renderResolved}
    </NativeChatSessionGate>
  )
}
