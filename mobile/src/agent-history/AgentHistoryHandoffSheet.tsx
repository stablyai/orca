import { useRef } from 'react'
import { ActionSheetContent, type ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ListSection } from '../ui/components/ListSection'
import { SegmentedControl } from '../ui/components/SegmentedControl'
import { Sheet } from '../ui/components/Sheet'
import { View } from '../ui/primitives'
import { MobileAgentTileGrid } from '../session/agent-launch/MobileAgentTileGrid'
import type { MobileNewTabAgentOption } from '../session/agent-launch/mobile-new-tab-agent-options'
import { useMobileNewTabAgentOptions } from '../session/agent-launch/use-mobile-new-tab-agent-options'
import { mobileAgentLoadStatusRow } from '../session/agent-launch/mobile-agent-load-status-row'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../transport/connection/connection-state'
import type { AgentSessionContinuationContextMode } from '../../../src/shared/agent-session/conversation-context/agent-session-continuation'

type Props = {
  visible: boolean
  sessionTitle: string
  agentOptions: readonly MobileNewTabAgentOption[]
  /** Loading, none, other-server or error; shown instead of the agent tiles. */
  agentStatusRow: ActionSheetAction | null
  /** Null when only the latest status can be handed over (no saved transcript). */
  contextMode: AgentSessionContinuationContextMode | null
  onContextModeChange: (mode: AgentSessionContinuationContextMode) => void
  onClose: () => void
  /** Runs after the sheet has gone without a pick. */
  onClosed?: () => void
  /** Runs after the sheet has gone. */
  onPick: (option: MobileNewTabAgentOption) => void
}

/** Desktop's Hand off to agent, laid out like the New Tab sheet: one tap on an agent starts it. */
export function AgentHistoryHandoffSheet({
  visible,
  sessionTitle,
  agentOptions,
  agentStatusRow,
  contextMode,
  onContextModeChange,
  onClose,
  onClosed,
  onPick
}: Props) {
  const t = useMobileTranslation()
  const pickedRef = useRef<MobileNewTabAgentOption | null>(null)
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      header={
        // Kept: ui SheetHeader's picker form has no subtitle for the session being handed off.
        <SheetHeader
          title={t('agentHistory.handoff.title', 'Hand off to agent')}
          {...(sessionTitle ? { subtitle: sessionTitle } : {})}
          onClose={onClose}
        />
      }
      onAfterClose={() => {
        const picked = pickedRef.current
        pickedRef.current = null
        if (picked) {
          onPick(picked)
        } else {
          onClosed?.()
        }
      }}
    >
      {contextMode ? (
        <ListSection variant="plain" header={t('agentHistory.handoff.context', 'Context')} first>
          <View key="context" className="px-4 pb-2">
            <SegmentedControl
              segments={[
                {
                  value: 'focused',
                  label: t('agentHistory.handoff.latestStatus', 'Latest status')
                },
                {
                  value: 'full',
                  label: t('agentHistory.handoff.fullTranscript', 'Full transcript')
                }
              ]}
              selected={contextMode}
              onSelect={onContextModeChange}
            />
          </View>
        </ListSection>
      ) : null}
      <ListSection
        variant="plain"
        header={t('session.sheets.agents', 'Agents')}
        first={!contextMode}
      >
        {agentStatusRow ? (
          <ActionSheetContent key="status" actions={[agentStatusRow]} />
        ) : (
          <MobileAgentTileGrid
            key="agents"
            options={agentOptions}
            showCliOnly={false}
            onPick={(option) => {
              pickedRef.current = option
              onClose()
            }}
          />
        )}
      </ListSection>
    </Sheet>
  )
}

/** The sheet for one session, loading the target workspace's agents only while it is up. */
export function AgentHistoryHandoffDrawer({
  client,
  connState,
  hostId,
  hostCapabilities,
  worktreeId,
  ...sheet
}: Omit<Props, 'agentOptions' | 'agentStatusRow'> & {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  hostCapabilities: readonly string[] | undefined
  worktreeId: string
}) {
  const t = useMobileTranslation()
  const agents = useMobileNewTabAgentOptions({
    client,
    connState,
    hostId,
    hostCapabilities,
    worktreeId,
    open: sheet.visible,
    prefetch: false
  })
  return (
    <AgentHistoryHandoffSheet
      {...sheet}
      agentOptions={agents.options}
      agentStatusRow={mobileAgentLoadStatusRow({
        loadState: agents.loadState,
        optionCount: agents.options.length,
        errorHint: t('session.usePanelRouteActions.checkHostHint', 'Check the host connection'),
        t
      })}
    />
  )
}
