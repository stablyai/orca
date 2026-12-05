import type { RefObject } from 'react'
import { BotServerOutageCard } from '@/components/bots/BotServerOutageCard'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { NativeChatComposer } from '../../composer/NativeChatComposer'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { NativeChatInstallSlot } from '../../host-access/NativeChatInstallSlot'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import { NativeChatQueuedMessageList } from '../../queue/NativeChatQueuedMessageList'
import { NativeChatDockStandaloneJoinedCardSlot } from './native-chat-dock-joined-card'
import { useNativeChatUsageLimitShown } from '../../usage/native-chat-usage-limit-shown-context'

type ComposerProps = Parameters<typeof NativeChatComposer>[0]

/** Bottom of a structured chat's dock: standalone joined card (when no joinable surface is shown),
 *  bot server outage recovery, agent install slot, and the chat composer. */
export function NativeChatStructuredDockFooter({
  pane,
  paneKey,
  composerRef,
  composerShown,
  botServerDown,
  hostOutage,
  install,
  agentLabel,
  setupFailedInCard,
  composerStopControls,
  steerHead,
  transport,
  notices,
  messages,
  queued
}: {
  pane: Omit<NativeChatStructuredViewProps, 'mode'>
  paneKey: string
  composerRef: RefObject<NativeChatComposerHandle | null>
  composerShown: boolean
  botServerDown: boolean
  hostOutage: Parameters<typeof BotServerOutageCard>[0]['outage'] | null
  install: Parameters<typeof NativeChatInstallSlot>[0]['install'] & {
    unavailableHint?: string
  }
  agentLabel: string
  setupFailedInCard: boolean
  composerStopControls: Partial<ComposerProps>
  steerHead: ComposerProps['steerHead']
  transport: NonNullable<ComposerProps['structuredTransport']>
  notices: ComposerProps['notices']
  messages: NonNullable<ComposerProps['recallSource']>['messages']
  queued: Omit<Parameters<typeof NativeChatQueuedMessageList>[0], 'agentName' | 'editAttachTo'>
}): React.JSX.Element {
  // The head card's shortcut is a send too: none while a usage limit still holds.
  const limitWaiting = useNativeChatUsageLimitShown()?.waiting === true
  return (
    <>
      <NativeChatQueuedMessageList
        {...queued}
        agentName={agentLabel}
        editAttachTo={{ terminalTabId: pane.tabId, agent: pane.agent, transport }}
      />
      <NativeChatDockStandaloneJoinedCardSlot />
      {botServerDown && hostOutage ? (
        <BotServerOutageCard key={hostOutage.environmentId} outage={hostOutage} />
      ) : null}
      {composerShown && (
        <NativeChatInstallSlot
          install={install}
          agentLabel={agentLabel}
          inCard={setupFailedInCard}
        />
      )}
      {composerShown ? (
        <NativeChatComposer
          ref={composerRef}
          terminalTabId={pane.tabId}
          paneKey={paneKey}
          draftScopeKey={structuredAgentSessionDraftScopeKey(pane.sessionId)}
          targetPtyId={null}
          agent={pane.agent}
          {...composerStopControls}
          unavailableHint={install.unavailableHint}
          steerHead={limitWaiting ? undefined : steerHead}
          structuredTransport={transport}
          notices={notices}
          recallSource={{ messages, withoutImageMarkers: true }}
        />
      ) : null}
    </>
  )
}
