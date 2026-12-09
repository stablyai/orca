import type { ComponentProps, RefObject } from 'react'
import { BotServerOutageCard } from '@/components/bots/BotServerOutageCard'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { NativeChatComposer } from '../../composer/NativeChatComposer'
import { NativeChatComposerTelemetryBadge } from '../../composer/controls/NativeChatComposerTelemetryBadge'
import type { NativeChatComposerHandle } from '../../composer/native-chat-composer-types'
import { NativeChatInstallSlot } from '../../host-access/NativeChatInstallSlot'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import { NativeChatSessionTelemetryProvider } from '../../usage/native-chat-session-telemetry-context'
import { NativeChatDockStandaloneJoinedCardSlot } from './native-chat-dock-joined-card'

const PROMPT_FOOTER_TEXT =
  'min-w-0 overflow-x-clip text-ellipsis text-2xs whitespace-nowrap [text-box:trim-both_cap_alphabetic]'

type ComposerProps = Parameters<typeof NativeChatComposer>[0]
type TelemetryProviderProps = ComponentProps<typeof NativeChatSessionTelemetryProvider>
type TelemetrySource = {
  epoch: TelemetryProviderProps['journalEpoch']
  liveJournalItems: TelemetryProviderProps['journalItems']
  latestTurn: { turn: NonNullable<TelemetryProviderProps['latestTurn']> } | null | undefined
  turnId: TelemetryProviderProps['turnId']
  liveContextUsage: TelemetryProviderProps['liveContextUsage']
  sessionSpend: TelemetryProviderProps['sessionSpend']
  contextUsage: TelemetryProviderProps['contextUsage']
  isWorking: boolean
}
type StopControls = {
  composer: Partial<ComposerProps>
  stopping: boolean
}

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
  stopControls,
  steerHead,
  transport,
  notices,
  messages,
  telemetrySource,
  awaitingInput,
  hasReadError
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
  stopControls: StopControls
  steerHead: ComposerProps['steerHead']
  transport: ComposerProps['structuredTransport']
  notices: ComposerProps['notices']
  messages: NonNullable<ComposerProps['recallSource']>['messages']
  telemetrySource: TelemetrySource
  awaitingInput: boolean
  hasReadError: boolean
}): React.JSX.Element {
  return (
    <>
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
      {composerShown || awaitingInput ? (
        <NativeChatSessionTelemetryProvider
          sessionId={pane.sessionId}
          journalEpoch={telemetrySource.epoch}
          journalItems={telemetrySource.liveJournalItems}
          latestTurn={telemetrySource.latestTurn?.turn ?? null}
          turnId={telemetrySource.turnId}
          liveContextUsage={telemetrySource.liveContextUsage}
          sessionSpend={telemetrySource.sessionSpend}
          contextUsage={telemetrySource.contextUsage}
          isWorking={telemetrySource.isWorking}
          stopping={stopControls.stopping}
          awaitingInput={awaitingInput}
          hasReadError={hasReadError}
        >
          {composerShown ? (
            <NativeChatComposer
              ref={composerRef}
              terminalTabId={pane.tabId}
              paneKey={paneKey}
              draftScopeKey={structuredAgentSessionDraftScopeKey(pane.sessionId)}
              targetPtyId={null}
              agent={pane.agent}
              {...stopControls.composer}
              unavailableHint={install.unavailableHint}
              steerHead={steerHead}
              structuredTransport={transport}
              notices={notices}
              recallSource={{ messages, withoutImageMarkers: true }}
            />
          ) : (
            <div className="shrink-0 bg-chat-pane">
              <div className="native-chat-composer-gutter pb-3">
                <div className="mx-auto flex h-5.5 w-full max-w-(--chat-content-max-width) min-w-0 items-center px-3 text-2xs text-chat-foreground-faint">
                  <span className="ml-auto flex min-w-0 shrink items-center empty:hidden">
                    <NativeChatComposerTelemetryBadge textClassName={PROMPT_FOOTER_TEXT} />
                  </span>
                </div>
              </div>
            </div>
          )}
        </NativeChatSessionTelemetryProvider>
      ) : null}
    </>
  )
}
