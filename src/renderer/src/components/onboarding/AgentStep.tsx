import { useState } from 'react'
import { ExternalLink, SquareTerminal } from 'lucide-react'
import { Trans } from 'react-i18next'
import { getAgentCatalog, type AgentCatalogEntry } from '@/lib/agent-catalog/agent-catalog'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { nativeChatPreferenceFor } from '../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useScrollEdgeFades } from '@/lib/list-interaction/use-scroll-edge-fades'
import { cn } from '@/lib/class-names'
import type { AgentSurface } from './use-onboarding-flow-types'
import { AgentPickerButton, AgentSectionHeader } from './AgentPickerButton'
import { YoloPermissionsControl } from './YoloPermissionsControl'
import {
  AgentSurfaceModeRow,
  ChatModeTerminalTip,
  NoChatAgentsNotice,
  TerminalFitNotice,
  TerminalModeChatTip
} from './AgentStepSurfaceSections'
import { shownRowCount, visibleWithOverflow } from '../../../../shared/list-overflow'
import { useHiddenDuplicateOpenCodeId } from '@/lib/agent-session/launch/inventory/use-opencode-duplicate-install'

const NO_CHAT_AGENTS: readonly TuiAgent[] = []
// Fallback cap when none of the featured agents are installed; the rest fold behind "Show more".
const FEATURED_AGENT_LIMIT = 6
// Product-picked lineup, in display order; only installed ones show up top.
const FEATURED_AGENT_ORDER: readonly TuiAgent[] = [
  'claude',
  'codex',
  'antigravity',
  'grok',
  'opencode2',
  'pi',
  'omp',
  'copilot',
  'cursor'
]

function featuredRank(id: TuiAgent): number {
  const rank = FEATURED_AGENT_ORDER.indexOf(id)
  return rank === -1 ? FEATURED_AGENT_ORDER.length : rank
}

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

const agentGridClass =
  'grid gap-2.5 @min-[290px]/agent-grid:grid-cols-2 @min-[520px]/agent-grid:grid-cols-3'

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
  const hiddenAgent = useHiddenDuplicateOpenCodeId([...detectedSet], selectedAgent, chatDetected)
  const fullCatalog = getAgentCatalog()
  const agentCatalog =
    hiddenAgent && hiddenAgent !== selectedAgent
      ? fullCatalog.filter((agent) => agent.id !== hiddenAgent)
      : fullCatalog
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
  // Without a chat-capable agent installed, Chat UI users see which ones to install.
  const worksInChat = noChatAgents
    ? agentCatalog.filter(
        (agent) => chatAgents.includes(agent.id) && !availableDetected.has(agent.id)
      )
    : []
  const chatSection = chatMode
    ? noChatAgents
      ? worksInChat
      : detected.filter((agent) => opensAsChat(agent.id))
    : []
  const terminalSection = chatMode ? detected.filter((agent) => !opensAsChat(agent.id)) : []
  const primary = chatMode
    ? []
    : hasDetected
      ? detected
      : agentCatalog
          .filter((agent) => FEATURED_AGENT_ORDER.includes(agent.id))
          .sort((a, b) => featuredRank(a.id) - featuredRank(b.id))
  // Installed agents share one list, chat-capable first; terminal-only tiles say so on the tile.
  const featured = noChatAgents ? primary : [...primary, ...chatSection, ...terminalSection]
  const listed = new Set([...primary, ...chatSection, ...terminalSection].map((agent) => agent.id))
  const fallbackRest = agentCatalog.filter((agent) => !listed.has(agent.id))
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
  const isPinned = (agent: AgentCatalogEntry): boolean => agent.id === pinnedInstalledId
  const isPriorityFeatured = (agent: AgentCatalogEntry): boolean =>
    FEATURED_AGENT_ORDER.includes(agent.id)
  // Uninstalled popular picks fall through to the capped overflow list below.
  const hasFeaturedInstalled = hasDetected && featured.some(isPriorityFeatured)
  const chatFallback = chatSection.some((agent) => isPriorityFeatured(agent) || isPinned(agent))
    ? undefined
    : chatSection[0]
  const featuredPicks = hasFeaturedInstalled
    ? featured
        .filter((agent) => isPriorityFeatured(agent) || isPinned(agent) || agent === chatFallback)
        .sort((a, b) => {
          if (chatMode) {
            const chatDelta = (opensAsChat(a.id) ? 0 : 1) - (opensAsChat(b.id) ? 0 : 1)
            if (chatDelta !== 0) {
              return chatDelta
            }
          }
          return featuredRank(a.id) - featuredRank(b.id)
        })
    : []
  const featuredShown =
    featuredPicks.length > 0
      ? featuredPicks
      : visibleWithOverflow(featured, FEATURED_AGENT_LIMIT, isPinned).visible
  const featuredShownIds = new Set(featuredShown.map((agent) => agent.id))
  const featuredHidden = featured.filter((agent) => !featuredShownIds.has(agent.id))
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
  const fallbackRestLabel = openState
    ? t('auto.components.onboarding.AgentStep.hideAgents', 'Hide agents')
    : t('auto.components.onboarding.AgentStep.showMoreAgents', 'Show {{count}} more agents →', {
        count: moreCount,
        defaultValue_one: 'Show {{count}} more agent →'
      })
  const useTerminal = (): void => onAgentSurfaceChange?.('terminal')
  const renderTile = (agent: AgentCatalogEntry, fromCollapsedSection: boolean) => (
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

  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto">
      {/* Onboarding chose the surface one page earlier; repeating it read-only only adds noise. */}
      {agentSurface && agentSurfaceSwitchable && (
        <AgentSurfaceModeRow surface={agentSurface} onChange={onAgentSurfaceChange} />
      )}
      {!hasDetected && !isDetecting && !chatMode && (
        <div className="shrink-0 rounded-lg border border-border px-4 py-3 text-xs text-muted-foreground">
          {t(
            'auto.components.onboarding.AgentStep.1eee1c7bd8',
            'No agents detected on your PATH. Pick one to install later, or continue with a blank terminal.'
          )}
        </div>
      )}
      {noChatAgents && (
        <NoChatAgentsNotice
          anyDetected={hasDetected}
          chatAgentLabels={agentCatalog
            .filter((agent) => chatAgents.includes(agent.id))
            .map((agent) => agent.label)}
          onUseTerminal={useTerminal}
        />
      )}
      {selectedTerminalOnly && (
        <TerminalFitNotice agentLabel={selectedTerminalOnly.label} onUseTerminal={useTerminal} />
      )}
      {selectedEntry && (
        <div className="flex shrink-0 items-center justify-between gap-3 rounded-lg border border-status-warning-border px-4 py-2.5 text-xs text-muted-foreground">
          <span>
            <Trans
              i18n={i18n}
              defaults={t(
                'auto.components.onboarding.AgentStep.agentNotOnPath',
                "<agent>{{agent}}</agent> isn't on your PATH yet. Orca will set it as your default and you can install it any time.",
                { agent: selectedEntry.label }
              )}
              components={{
                agent: <span className="font-medium text-foreground" />
              }}
            />
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0"
            onClick={(event) => openAppHttpLink(selectedEntry.homepageUrl, { event })}
          >
            {t('auto.components.onboarding.AgentStep.9c163bb0e0', 'Install instructions')}
            <ExternalLink className="size-3" />
          </Button>
        </div>
      )}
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
          <div className={agentGridClass} aria-busy="true">
            {[0, 1, 2].map((key) => (
              <div
                key={key}
                className="h-[54px] animate-pulse rounded-lg border border-border bg-muted/50"
              />
            ))}
          </div>
        ) : (
          <>
            {noChatAgents ? (
              <>
                {chatSection.length > 0 && (
                  <div className="space-y-3">
                    <AgentSectionHeader
                      label={t('components.onboarding.agentStep.worksInChat', 'Works in Chat UI')}
                      count={chatSection.length}
                    />
                    <div className={agentGridClass}>
                      {chatSection.map((agent) => renderTile(agent, false))}
                    </div>
                  </div>
                )}
                {terminalSection.length > 0 && (
                  <div className="space-y-3">
                    <AgentSectionHeader
                      label={t(
                        'components.onboarding.agentStep.terminalAgents',
                        'Available as terminal agents'
                      )}
                      count={terminalSection.length}
                    />
                    <div className={agentGridClass}>
                      {terminalSection.map((agent) => renderTile(agent, false))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              featuredShown.length > 0 && (
                <div className="space-y-3">
                  {(hasDetected || !chatMode) && (
                    <AgentSectionHeader
                      label={
                        hasDetected
                          ? t(
                              'auto.components.onboarding.AgentStep.d7b3ef168b',
                              'Detected on your system'
                            )
                          : t('auto.components.onboarding.AgentStep.e6a369bd04', 'Popular agents')
                      }
                      count={featuredShown.length}
                    />
                  )}
                  <div className={agentGridClass}>
                    {featuredShown.map((agent) => renderTile(agent, false))}
                  </div>
                </div>
              )
            )}
            {moreCount > 0 && !moreFolds && (
              <div className="space-y-5">
                {featuredHidden.length > 0 && (
                  <div className={agentGridClass}>
                    {featuredHidden.map((agent) => renderTile(agent, false))}
                  </div>
                )}
                {fallbackRest.length > 0 && (
                  <div className="space-y-3">
                    {hasDetected && (
                      <AgentSectionHeader
                        label={t('components.onboarding.agentStep.notInstalled', 'Not installed')}
                        count={fallbackRest.length}
                      />
                    )}
                    <div className={agentGridClass}>
                      {fallbackRest.map((agent) => renderTile(agent, false))}
                    </div>
                  </div>
                )}
              </div>
            )}
            {moreFolds && (
              <Collapsible open={openState} onOpenChange={handleDisclosureOpenChange}>
                <CollapsibleTrigger className="cursor-pointer text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:mb-3">
                  {fallbackRestLabel}
                </CollapsibleTrigger>
                <CollapsibleContent className="collapsible-height-content">
                  <div className="space-y-5">
                    {featuredHidden.length > 0 && (
                      <div className={agentGridClass}>
                        {featuredHidden.map((agent) => renderTile(agent, true))}
                      </div>
                    )}
                    {fallbackRest.length > 0 && (
                      <div className="space-y-3">
                        {hasDetected && (
                          <AgentSectionHeader
                            label={t(
                              'components.onboarding.agentStep.notInstalled',
                              'Not installed'
                            )}
                            count={fallbackRest.length}
                          />
                        )}
                        <div className={agentGridClass}>
                          {fallbackRest.map((agent) => renderTile(agent, true))}
                        </div>
                      </div>
                    )}
                  </div>
                </CollapsibleContent>
              </Collapsible>
            )}
          </>
        )}
      </section>
      {/* The step subtitle covers this in onboarding; the checklist page has no subtitle. */}
      {agentSurface === 'chat' && agentSurfaceSwitchable && <ChatModeTerminalTip />}
      {agentSurface === 'terminal' && !agentSurfaceSwitchable && (
        <TerminalModeChatTip onUseChat={() => onAgentSurfaceChange?.('chat')} />
      )}
      <YoloPermissionsControl
        yoloPermissions={yoloPermissions}
        onYoloPermissionsChange={onYoloPermissionsChange}
      />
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
