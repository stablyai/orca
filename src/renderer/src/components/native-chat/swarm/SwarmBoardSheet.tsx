import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import { Cloud, Network, RefreshCw, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SwarmMember,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { NativeChatSubagentSheetHost } from '../subagents/NativeChatSubagentSheetLayer'
import { trapNativeChatSubagentSheetTab } from '../subagents/native-chat-subagent-sheet-tab'
import { summarizeSwarmCounts, type SwarmBoardTab } from './swarm-board-model'
import { SwarmFeedTab } from './SwarmFeedTab'
import { SwarmGraphTab } from './SwarmGraphTab'
import { SwarmMembersTab } from './SwarmMembersTab'
import { SwarmMemberTranscriptView } from './SwarmMemberTranscriptView'
import { SwarmOverviewTab } from './SwarmOverviewTab'
import type { UseSwarmBoardStateResult } from './use-swarm-board-state'

export type { SwarmBoardTab }

export type SwarmBoardSheetProps = {
  open: boolean
  onClose: () => void
  target: SwarmTarget
  state: UseSwarmBoardStateResult
  initialTab?: SwarmBoardTab
  initialMemberName?: string | null
  onInsertMention?: (mentionText: string) => void
  onOpenSubagentTranscript?: (memberName: string, conversationId: string) => boolean
  onOpenWorkspacePath?: (workspacePath: string) => void
}

// Match NativeChatSubagentSheet geometry: 80% height, min 320px, full height on short panes.
const SHEET_STYLE: React.CSSProperties = {
  height: 'max(80%, min(100%, calc((400px - 100%) * 1000)))',
  minHeight: 'min(320px, 100%)'
}

function isBoardTab(value: string): value is SwarmBoardTab {
  return value === 'overview' || value === 'board' || value === 'members' || value === 'graph'
}

export function SwarmBoardSheet({
  open,
  onClose,
  state,
  initialTab = 'overview',
  initialMemberName = null,
  onInsertMention,
  onOpenSubagentTranscript,
  onOpenWorkspacePath
}: SwarmBoardSheetProps): React.JSX.Element | null {
  const t = useTranslate()
  const titleId = useId()
  const host = useContext(NativeChatSubagentSheetHost)
  const sheetRef = useRef<HTMLDivElement>(null)

  const [activeTab, setActiveTab] = useState<SwarmBoardTab>(initialTab)
  const [selectedMemberName, setSelectedMemberName] = useState<string | null>(initialMemberName)
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null)
  const [feedAgentFilter, setFeedAgentFilter] = useState<string | null>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    setActiveTab(initialTab)
    setSelectedMemberName(initialMemberName ?? null)
  }, [initialMemberName, initialTab, open])

  const hostElement = host?.element ?? null
  const setHostShown = host?.setShown
  useLayoutEffect(() => {
    if (!open || !hostElement) {
      return undefined
    }
    setHostShown?.(true)
    return () => setHostShown?.(false)
  }, [hostElement, open, setHostShown])

  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const sheet = sheetRef.current
    const active = document.activeElement
    if (sheet && (active === null || active === document.body || !sheet.contains(active))) {
      sheet.focus({ preventScroll: true })
    }
  }, [open, hostElement])

  const snapshot = state.snapshot
  const counts = useMemo(() => (snapshot ? summarizeSwarmCounts(snapshot) : null), [snapshot])

  const selectedMember = useMemo<SwarmMember | null>(() => {
    if (!snapshot || !selectedMemberName) {
      return null
    }
    return snapshot.members.find((m) => m.name === selectedMemberName) ?? null
  }, [selectedMemberName, snapshot])

  const handleOpenMember = useCallback(
    (member: SwarmMember) => {
      if (onOpenSubagentTranscript && member.conversationId) {
        const delegated = onOpenSubagentTranscript(member.name, member.conversationId)
        if (delegated) {
          return
        }
      }
      setSelectedMemberName(member.name)
    },
    [onOpenSubagentTranscript]
  )

  const handleJumpToSeq = useCallback((seq: number) => {
    setSelectedMemberName(null)
    setFeedAgentFilter(null)
    setActiveTab('board')
    setHighlightedSeq(seq)
  }, [])

  const handleFilterByMember = useCallback((memberName: string) => {
    setSelectedMemberName(null)
    setHighlightedSeq(null)
    setFeedAgentFilter(memberName)
    setActiveTab('board')
  }, [])

  if (!open) {
    return null
  }

  const title = snapshot?.title || t('components.native-chat.swarm.boardTitle', 'Swarm Board')

  const sheetContent = (
    <>
      <div
        aria-hidden
        className="absolute inset-0 z-40 bg-media-scrim animate-in fade-in-0 duration-[220ms] motion-reduce:animate-none"
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          trapNativeChatSubagentSheetTab(event, event.currentTarget)
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (selectedMember) {
              setSelectedMemberName(null)
            } else {
              onClose()
            }
          }
        }}
        style={SHEET_STYLE}
        className="@container/swarm-sheet absolute inset-x-0 bottom-0 z-40 flex max-h-full flex-col overflow-hidden rounded-t-[14px] border-t border-chat-composer-border bg-chat-sheet [--chat-pane:var(--chat-sheet)] shadow-floating outline-none animate-in slide-in-from-bottom duration-[220ms] motion-reduce:animate-none"
      >
        <header className="shrink-0 border-b border-border/60 px-4 pt-2.5 pb-0">
          <div className="flex items-start justify-between gap-2 pb-2">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Network aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <h1
                  id={titleId}
                  className="truncate text-sm font-semibold text-chat-foreground-strong"
                >
                  {title}
                </h1>
                {snapshot && !snapshot.sourceAnchor.isLocal ? (
                  <Badge variant="warning">
                    <Cloud aria-hidden />
                    {t('components.native-chat.swarm.remoteBadge', 'Remote board')}
                  </Badge>
                ) : null}
              </div>

              {counts ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-chat-foreground-faint tabular-nums">
                  {counts.active > 0 ? (
                    <span className="text-agent-working-text">
                      {t('components.native-chat.swarm.counts.active', '{{count}} active', {
                        count: counts.active
                      })}
                    </span>
                  ) : null}
                  <span>
                    {t('components.native-chat.swarm.counts.waiting', '{{count}} waiting', {
                      count: counts.waiting
                    })}
                  </span>
                  {counts.killed > 0 ? (
                    <span>
                      {t('components.native-chat.swarm.counts.killed', '{{count}} killed', {
                        count: counts.killed
                      })}
                    </span>
                  ) : null}
                  <span>
                    {' · '}
                    {t('components.native-chat.swarm.counts.posts', '{{count}} posts', {
                      count: snapshot?.nonControlCount ?? 0
                    })}
                  </span>
                </div>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={state.isLoading}
                    aria-label={t('components.native-chat.swarm.refresh', 'Refresh')}
                    onClick={() => void state.refresh()}
                  >
                    <RefreshCw aria-hidden />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {t('components.native-chat.swarm.refresh', 'Refresh')}
                </TooltipContent>
              </Tooltip>

              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('components.native-chat.swarm.close', 'Close')}
                onClick={onClose}
              >
                <X aria-hidden />
              </Button>
            </div>
          </div>

          {!selectedMember ? (
            <Tabs
              value={activeTab}
              onValueChange={(value) => {
                if (isBoardTab(value)) {
                  setActiveTab(value)
                }
              }}
            >
              <TabsList variant="line" size="header" className="h-8 w-full justify-start">
                <TabsTrigger value="overview">
                  {t('components.native-chat.swarm.tabs.overview', 'Overview')}
                </TabsTrigger>
                <TabsTrigger value="board">
                  {t('components.native-chat.swarm.tabs.board', 'Board')}
                </TabsTrigger>
                <TabsTrigger value="members">
                  {t('components.native-chat.swarm.tabs.members', 'Members')}
                </TabsTrigger>
                <TabsTrigger value="graph">
                  {t('components.native-chat.swarm.tabs.graph', 'Graph')}
                </TabsTrigger>
              </TabsList>
            </Tabs>
          ) : null}
        </header>

        {!snapshot ? (
          <div className="flex min-h-0 flex-1 items-center justify-center px-4 py-10 text-xs text-muted-foreground">
            {state.isLoading ? (
              <div className="flex items-center gap-2">
                <LoadingSpinner className="size-4" />
                <span>{t('components.native-chat.swarm.loading', 'Loading swarm board…')}</span>
              </div>
            ) : state.error ? (
              <span className="text-destructive">{state.error}</span>
            ) : (
              <span>{t('components.native-chat.swarm.empty', 'No active swarm found.')}</span>
            )}
          </div>
        ) : selectedMember ? (
          <SwarmMemberTranscriptView
            member={selectedMember}
            loadMemberTranscript={state.loadMemberTranscript}
            onBack={() => setSelectedMemberName(null)}
            onInsertMention={onInsertMention}
          />
        ) : activeTab === 'overview' ? (
          <SwarmOverviewTab
            snapshot={snapshot}
            loadFrameDataUrl={state.loadFrameDataUrl}
            onOpenMember={handleOpenMember}
            onJumpToSeq={handleJumpToSeq}
          />
        ) : activeTab === 'board' ? (
          <SwarmFeedTab
            snapshot={snapshot}
            hasMoreMessages={state.hasMoreMessages}
            isLoadingMoreMessages={state.isLoadingMoreMessages}
            onLoadOlderMessages={state.loadOlderMessages}
            highlightedSeq={highlightedSeq}
            initialAgentFilter={feedAgentFilter}
            onClearAgentFilter={() => setFeedAgentFilter(null)}
            onSelectSeq={handleJumpToSeq}
            onOpenMember={handleOpenMember}
            onInsertMention={onInsertMention}
          />
        ) : activeTab === 'members' ? (
          <SwarmMembersTab
            snapshot={snapshot}
            onOpenMember={handleOpenMember}
            onInsertMention={onInsertMention}
            onOpenWorkspacePath={onOpenWorkspacePath}
          />
        ) : (
          <SwarmGraphTab snapshot={snapshot} onFilterByMember={handleFilterByMember} />
        )}
      </div>
    </>
  )

  return hostElement ? createPortal(sheetContent, hostElement) : sheetContent
}
