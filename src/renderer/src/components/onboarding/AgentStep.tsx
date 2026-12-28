import { useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { getAgentCatalog, type AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { Collapse } from '@/components/ui/collapse'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { nativeChatPreferenceFor } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { useTranslate } from '@/i18n/use-translate'
import { useScrollEdgeFades } from '@/lib/list-interaction/use-scroll-edge-fades'
import { cn } from '@/lib/class-names'
import type { AgentSurface } from './use-onboarding-flow-types'
import { AgentNotOnPathNotice } from './AgentNotOnPathNotice'
import { AgentPickerButton } from './AgentPickerButton'
import { YoloPermissionsControl } from './YoloPermissionsControl'
import {
  AgentSurfaceModeRow,
  ChatModeTerminalTip,
  NoChatAgentsNotice,
  TerminalFitNotice,
  TerminalModeChatTip
} from './AgentStepSurfaceSections'
import { AgentOverflowSections, AgentTileSection, AgentTilesSkeleton } from './AgentTileSections'
import { agentStepFeaturedPicks, agentStepSections } from './agent-step-lineup'
import { shownRowCount } from '../../../../shared/list-overflow'

const NO_CHAT_AGENTS: readonly TuiAgent[] = []

type AgentStepProps = {
  /** Omitted: a plain default-agent picker without Chat UI labels. */
  agentSurface?: AgentSurface
  onAgentSurfaceChange?: (surface: AgentSurface) => void
  /** Pick Chat UI or Terminal on this page, where no earlier page chose it. */
  agentSurfaceSwitchable?: boolean
  selectedAgent: TuiAgent | null
  // Record whether the click came from the details disclosure for onboarding_agent_picked telemetry.
  onSelect: (agent: TuiAgent, fromCollapsedSection: boolean) => void
  detectedSet: Set<TuiAgent>
  isDetecting: boolean
  chatAgents?: readonly TuiAgent[]
  chatDetected?: readonly TuiAgent[] | null
  nativeChatProviders?: GlobalSettings['nativeChatProviders']
  yoloPermissions?: boolean
  onYoloPermissionsChange?: (enabled: boolean) => void
}

export function AgentStep({
  agentSurface,
  onAgentSurfaceChange,
  agentSurfaceSwitchable = false,
  selectedAgent,
  onSelect,
  detectedSet,
  isDetecting,
  chatAgents = NO_CHAT_AGENTS,
  chatDetected = null,
  nativeChatProviders,
  yoloPermissions = true,
  onYoloPermissionsChange
}: AgentStepProps) {
  const t = useTranslate()
  const agentCatalog = getAgentCatalog()
  const gridFades = useScrollEdgeFades<HTMLElement>()
  const chatMode = agentSurface === 'chat'
  // Chat runs only on native installs; an agent found only in WSL opens in a terminal.
  const opensAsChat = (id: TuiAgent): boolean =>
    chatAgents.includes(id) &&
    nativeChatPreferenceFor({ agentDefaultSurface: 'chat', nativeChatProviders }, id) &&
    (!detectedSet.has(id) || chatDetected === null || chatDetected.includes(id))
  const availableDetected = new Set([
    ...detectedSet,
    ...(chatMode ? (chatDetected ?? []).filter(opensAsChat) : [])
  ])
  const detected = agentCatalog.filter((agent) => availableDetected.has(agent.id))
  const hasDetected = detected.length > 0
  const anyChatDetected =
    chatDetected === null
      ? detected.some((agent) => chatAgents.includes(agent.id))
      : chatDetected.length > 0
  const noChatAgents = chatMode && !isDetecting && chatDetected !== null && !anyChatDetected
  const { chatSection, terminalSection, featured, fallbackRest } = agentStepSections({
    agentCatalog,
    detected,
    chatAgents,
    opensAsChat,
    chatMode,
    noChatAgents
  })
  const selectedEntryIsCollapsed =
    selectedAgent != null && fallbackRest.some((a) => a.id === selectedAgent)
  // Auto-open when selection enters the fallback bucket; never force-close a disclosure the user can toggle.
  const [openState, setOpenState] = useState(selectedEntryIsCollapsed)
  const [previousSelectedEntryIsCollapsed, setPreviousSelectedEntryIsCollapsed] =
    useState(selectedEntryIsCollapsed)
  if (selectedEntryIsCollapsed !== previousSelectedEntryIsCollapsed) {
    setPreviousSelectedEntryIsCollapsed(selectedEntryIsCollapsed)
    if (selectedEntryIsCollapsed && !openState) {
      setOpenState(true)
    }
  }
  // Freeze the pinned non-featured pick while expanded so clicking inside the disclosure keeps focus in place.
  const [pinnedInstalledId, setPinnedInstalledId] = useState<string | null>(selectedAgent)
  if (!openState && pinnedInstalledId !== selectedAgent) {
    setPinnedInstalledId(selectedAgent)
  }
  const handleDisclosureOpenChange = (nextOpen: boolean): void => {
    setOpenState(nextOpen)
    if (!nextOpen) {
      setPinnedInstalledId(selectedAgent)
    }
  }
  const { featuredShown, featuredHidden } = agentStepFeaturedPicks({
    featured,
    chatSection,
    hasDetected,
    chatMode,
    opensAsChat,
    pinnedInstalledId
  })
  const moreCount = featuredHidden.length + fallbackRest.length
  const moreFolds = shownRowCount(moreCount, 0) < moreCount
  // Placeholders until detection settles, so labels and the auto-pick don't flip under the pointer.
  const showSkeleton = agentSurface !== undefined && isDetecting && !hasDetected
  const selectedEntry =
    selectedAgent &&
    !availableDetected.has(selectedAgent) &&
    (!chatMode || !chatAgents.includes(selectedAgent) || chatDetected !== null)
      ? agentCatalog.find((a) => a.id === selectedAgent)
      : undefined
  const selectedTerminalOnly =
    chatMode && anyChatDetected && selectedAgent !== null && availableDetected.has(selectedAgent)
      ? agentCatalog.find((a) => a.id === selectedAgent && !opensAsChat(a.id))
      : undefined
  const [lastSelectedEntry, setLastSelectedEntry] = useState(selectedEntry)
  if (selectedEntry && lastSelectedEntry !== selectedEntry) {
    setLastSelectedEntry(selectedEntry)
  }
  const [lastTerminalOnly, setLastTerminalOnly] = useState(selectedTerminalOnly)
  if (selectedTerminalOnly && lastTerminalOnly !== selectedTerminalOnly) {
    setLastTerminalOnly(selectedTerminalOnly)
  }
  const featuredLabel = hasDetected
    ? t('auto.components.onboarding.AgentStep.d7b3ef168b', 'Detected on your system')
    : chatMode
      ? undefined
      : t('auto.components.onboarding.AgentStep.e6a369bd04', 'Popular agents')
  const fallbackRestLabel = openState
    ? t('auto.components.onboarding.AgentStep.hideAgents', 'Hide agents')
    : t('auto.components.onboarding.AgentStep.showMoreAgents', 'Show {{count}} more agents →', {
        count: moreCount,
        defaultValue_one: 'Show {{count}} more agent →'
      })
  const useTerminal = (): void => onAgentSurfaceChange?.('terminal')
  const renderTile = (agent: AgentCatalogEntry, fromCollapsedSection = false) => (
    <AgentPickerButton
      key={agent.id}
      agent={agent}
      selected={selectedAgent === agent.id}
      detail={
        !noChatAgents && chatMode && !opensAsChat(agent.id) ? opensInTerminalDetail(t) : undefined
      }
      onClick={() => onSelect(agent.id, fromCollapsedSection)}
    />
  )

  const renderedEntry = selectedEntry ?? lastSelectedEntry
  const renderedTerminalOnly = selectedTerminalOnly ?? lastTerminalOnly

  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col overflow-y-auto">
      {/* Onboarding chose the surface one page earlier; repeating it read-only only adds noise. */}
      {agentSurface && agentSurfaceSwitchable && (
        <div className="shrink-0 pb-5">
          <AgentSurfaceModeRow surface={agentSurface} onChange={onAgentSurfaceChange} />
        </div>
      )}
      <AgentStepNotices
        showNoneDetected={!hasDetected && !isDetecting && !chatMode}
        noChatAgents={noChatAgents}
        hasDetected={hasDetected}
        chatAgentLabels={agentCatalog
          .filter((agent) => chatAgents.includes(agent.id))
          .map((agent) => agent.label)}
        showTerminalOnly={Boolean(selectedTerminalOnly)}
        renderedTerminalOnly={renderedTerminalOnly}
        showSelectedEntry={Boolean(selectedEntry)}
        renderedEntry={renderedEntry}
        onUseTerminal={useTerminal}
      />
      <section
        ref={gridFades.ref}
        data-agent-grid-scroll
        className={cn(
          '@container/agent-grid scrollbar-sleek space-y-5 overflow-y-auto pr-1',
          // Floor keeps ~2 tile rows visible; the outer scroller absorbs short bodies.
          showSkeleton ? 'shrink-0' : 'min-h-[7.5rem]',
          gridFades.className
        )}
      >
        {showSkeleton ? (
          <AgentTilesSkeleton />
        ) : (
          <>
            {noChatAgents ? (
              <>
                {chatSection.length > 0 && (
                  <AgentTileSection
                    label={t('components.onboarding.agentStep.worksInChat', 'Works in Chat UI')}
                    agents={chatSection}
                    renderTile={renderTile}
                  />
                )}
                {terminalSection.length > 0 && (
                  <AgentTileSection
                    label={t(
                      'components.onboarding.agentStep.terminalAgents',
                      'Available as terminal agents'
                    )}
                    agents={terminalSection}
                    renderTile={renderTile}
                  />
                )}
              </>
            ) : (
              featuredShown.length > 0 && (
                <AgentTileSection
                  label={featuredLabel}
                  agents={featuredShown}
                  renderTile={renderTile}
                />
              )
            )}
            {moreCount > 0 && !moreFolds && (
              <AgentOverflowSections
                featuredHidden={featuredHidden}
                fallbackRest={fallbackRest}
                hasDetected={hasDetected}
                renderTile={renderTile}
              />
            )}
            {moreFolds && (
              <Collapsible open={openState} onOpenChange={handleDisclosureOpenChange}>
                <CollapsibleTrigger className="cursor-pointer text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:mb-3">
                  {fallbackRestLabel}
                </CollapsibleTrigger>
                <CollapsibleContent className="collapsible-height-content">
                  <AgentOverflowSections
                    featuredHidden={featuredHidden}
                    fallbackRest={fallbackRest}
                    hasDetected={hasDetected}
                    renderTile={(agent) => renderTile(agent, true)}
                  />
                </CollapsibleContent>
              </Collapsible>
            )}
          </>
        )}
      </section>
      {/* The step subtitle covers this in onboarding; the checklist page has no subtitle. */}
      <Collapse open={agentSurface === 'chat' && agentSurfaceSwitchable} className="shrink-0">
        <div className="pt-5">
          <ChatModeTerminalTip />
        </div>
      </Collapse>
      <Collapse open={agentSurface === 'terminal' && !agentSurfaceSwitchable} className="shrink-0">
        <div className="pt-5">
          <TerminalModeChatTip onUseChat={() => onAgentSurfaceChange?.('chat')} />
        </div>
      </Collapse>
      <div className="mt-5 shrink-0">
        <YoloPermissionsControl
          yoloPermissions={yoloPermissions}
          onYoloPermissionsChange={onYoloPermissionsChange}
        />
      </div>
    </div>
  )
}

function opensInTerminalDetail(t: ReturnType<typeof useTranslate>): React.ReactNode {
  return (
    <>
      <SquareTerminal />
      {t('components.onboarding.agentStep.opensInTerminal', 'Opens in a terminal')}
    </>
  )
}

function AgentStepNotices({
  showNoneDetected,
  noChatAgents,
  hasDetected,
  chatAgentLabels,
  showTerminalOnly,
  renderedTerminalOnly,
  showSelectedEntry,
  renderedEntry,
  onUseTerminal
}: {
  showNoneDetected: boolean
  noChatAgents: boolean
  hasDetected: boolean
  chatAgentLabels: string[]
  showTerminalOnly: boolean
  renderedTerminalOnly: AgentCatalogEntry | null | undefined
  showSelectedEntry: boolean
  renderedEntry: AgentCatalogEntry | null | undefined
  onUseTerminal: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <Collapse open={showNoneDetected} className="shrink-0">
        <div className="pb-5">
          <div className="rounded-lg border border-border px-4 py-3 text-xs text-muted-foreground">
            {t(
              'auto.components.onboarding.AgentStep.1eee1c7bd8',
              'No agents detected on your PATH. Pick one to install later, or continue with a blank terminal.'
            )}
          </div>
        </div>
      </Collapse>
      <Collapse open={noChatAgents} className="shrink-0">
        <div className="pb-5">
          <NoChatAgentsNotice
            anyDetected={hasDetected}
            chatAgentLabels={chatAgentLabels}
            onUseTerminal={onUseTerminal}
          />
        </div>
      </Collapse>
      <Collapse open={showTerminalOnly} className="shrink-0">
        {renderedTerminalOnly ? (
          <div className="pb-5">
            <TerminalFitNotice
              agentLabel={renderedTerminalOnly.label}
              onUseTerminal={onUseTerminal}
            />
          </div>
        ) : null}
      </Collapse>
      <Collapse open={showSelectedEntry} className="shrink-0">
        {renderedEntry ? (
          <div className="pb-5">
            <AgentNotOnPathNotice agent={renderedEntry} />
          </div>
        ) : null}
      </Collapse>
    </>
  )
}
