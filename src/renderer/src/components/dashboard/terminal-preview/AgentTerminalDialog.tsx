import { Suspense, useMemo, useRef } from 'react'
import { SquareArrowOutUpRight, XIcon } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  dashboardCardDisplayState,
  type DashboardCard,
  type DashboardRevealAgentArgs as AgentRevealArgs
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { NativeChatLoadingCue } from '@/components/native-chat/host-access/NativeChatLoadingCue'
import { AgentTerminalPreview } from './AgentTerminalPreview'
import { isAgentTerminalPreviewTarget } from './agent-terminal-preview-target'
import { AgentCardLastMessages, hasAgentCardLastMessages } from '../board/AgentCardLastMessages'
import { terminalPreviewUnavailableMessage } from './terminal-preview-unavailable-message'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isTerminalPaneCloseChord } from '../../terminal-pane/input/keyboard/terminal-shortcut-policy'

// The chat's rows are a large chunk, so only opening a chat's preview loads them.
const AgentChatPreview = lazyWithRetry(() => import('../chat-preview/AgentChatPreview'))

type AgentTerminalDialogProps = {
  /** The agent shown in the dialog; null renders the dialog closed. */
  card: DashboardCard | null
  onOpenChange: (open: boolean) => void
  /** Pop-outs reveal through IPC; in-window hosts activate the pane locally. */
  onReveal: (args: AgentRevealArgs) => void
  onBrowserForeground?: () => void
}

type AgentTerminalFrameProps = Omit<AgentTerminalDialogProps, 'card'> & {
  card: DashboardCard
  /** The runtime serving the card's chat; null when it has none to show. */
  chatTarget: RuntimeClientTarget | null
  title: React.ReactNode
  previewClassName?: string
}

function AgentTerminalFrame({
  card,
  chatTarget,
  title,
  previewClassName,
  onOpenChange,
  onReveal,
  onBrowserForeground
}: AgentTerminalFrameProps): React.JSX.Element {
  const t = useTranslate()
  const reveal = (): void => {
    onReveal({
      repoId: card.repoId,
      worktreeId: card.worktreeId,
      executionHostId: card.executionHostId,
      tabId: card.tabId,
      leafId: card.leafId
    })
    onOpenChange(false)
  }

  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 px-2.5 py-2">
        <span className="inline-flex shrink-0">
          <AgentTypeIcon agentType={card.agentType} size={13} />
        </span>
        {title}
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {formatAgentTypeLabel(card.agentType)} ·{' '}
          {agentStateLabel(dashboardCardDisplayState(card))}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="ml-auto opacity-70 hover:opacity-100"
          onClick={() => onOpenChange(false)}
        >
          <XIcon className="size-4" />
          <span className="sr-only">{t('dashboardPopout.terminal.close', 'Close')}</span>
        </Button>
      </div>
      {card.ptyId ? (
        <AgentTerminalPreview
          ptyId={card.ptyId}
          terminalInput={card.terminalInput ?? null}
          linkSource={
            onBrowserForeground
              ? {
                  worktreeId: card.worktreeId,
                  executionHostId: card.executionHostId,
                  tabId: card.tabId,
                  ptyId: card.ptyId
                }
              : undefined
          }
          onBrowserForeground={
            onBrowserForeground
              ? () => {
                  onOpenChange(false)
                  onBrowserForeground()
                }
              : undefined
          }
          className={previewClassName}
          onRequestClose={() => onOpenChange(false)}
        />
      ) : card.chatSessionId && chatTarget ? (
        <div className="h-[calc(100vh-140px)] min-h-0">
          <Suspense fallback={<NativeChatLoadingCue />}>
            <AgentChatPreview
              key={card.chatSessionId}
              sessionId={card.chatSessionId}
              target={chatTarget}
              worktreeId={card.worktreeId}
              agent={card.agentType}
              lastMessages={
                hasAgentCardLastMessages(card) ? (
                  <AgentCardLastMessages card={card} clamp={false} className="mt-2 gap-1.5" />
                ) : null
              }
            />
          </Suspense>
        </div>
      ) : (
        <div className="scrollbar-sleek max-h-[calc(100vh-140px)] min-h-0 flex-1 overflow-y-auto px-2.5 pb-2">
          <div className="text-[11px] text-muted-foreground">
            {terminalPreviewUnavailableMessage({ hostKind: card.hostKind }, t)}
          </div>
          {hasAgentCardLastMessages(card) ? (
            <AgentCardLastMessages card={card} clamp={false} className="mt-2 gap-1.5" />
          ) : null}
        </div>
      )}
      <div className="flex shrink-0 items-center gap-1.5 px-2.5 py-1.5">
        <Button type="button" variant="outline" size="xs" className="ml-auto" onClick={reveal}>
          <SquareArrowOutUpRight className="size-3" />
          {t('dashboardPopout.terminal.focusWorktree', 'Open worktree')}
        </Button>
      </div>
    </>
  )
}

/** Board-owned dialogs survive bucket moves that remount cards; only an explicit user dismissal closes them. */
export function AgentTerminalDialog({
  card,
  onOpenChange,
  onReveal,
  onBrowserForeground
}: AgentTerminalDialogProps): React.JSX.Element {
  const titleRef = useRef<HTMLDivElement>(null)
  const focusHandoff = useRef(false)
  const chatHostId = card?.chatSessionId ? card.executionHostId : undefined
  const chatTarget = useMemo(() => structuredAgentSessionTargetForHost(chatHostId), [chatHostId])
  const changeOpen = (open: boolean): void => {
    focusHandoff.current = false
    onOpenChange(open)
  }
  const handoff = onBrowserForeground
    ? () => {
        focusHandoff.current = true
        onBrowserForeground()
      }
    : undefined
  return (
    <Dialog open={card !== null} onOpenChange={changeOpen}>
      {card ? (
        <DialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (focusHandoff.current) {
              event.preventDefault()
            }
            focusHandoff.current = false
          }}
          size="flush"
          // A live terminal needs the window's width and a chat its column; text-only content keeps sm:max-w-lg.
          className={cn(
            'flex flex-col',
            card.ptyId
              ? 'w-[calc(100vw-40px)] max-w-none sm:max-w-none'
              : chatTarget && 'w-[calc(100vw-40px)] sm:max-w-4xl'
          )}
          // Place the close control in the compact header; the default absolute offsets assume dialog padding.
          showCloseButton={false}
          // Outside the terminal, the chord that closes the preview from inside it still closes it.
          onKeyDown={(e) => {
            if (
              !e.repeat &&
              !isAgentTerminalPreviewTarget(e.target) &&
              isTerminalPaneCloseChord(
                e.nativeEvent,
                getShortcutPlatform(),
                useAppStore.getState().keybindings
              )
            ) {
              e.preventDefault()
              changeOpen(false)
            }
          }}
          // Let xterm consume Escape as interrupt without closing the dialog; outside clicks still dismiss.
          onEscapeKeyDown={(e) => {
            if (e.target instanceof HTMLElement && e.target.closest('.xterm')) {
              e.preventDefault()
            }
          }}
          // Only a click or Tab into the terminal hands the agent the keyboard; until then Escape closes the dialog.
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            titleRef.current?.focus()
          }}
        >
          <AgentTerminalFrame
            card={card}
            chatTarget={chatTarget}
            title={
              <div ref={titleRef} tabIndex={-1} className="min-w-0 outline-none">
                <DialogTitle className="text-[12px] leading-normal font-semibold">
                  {card.worktreeName}
                </DialogTitle>
              </div>
            }
            onOpenChange={changeOpen}
            onReveal={onReveal}
            onBrowserForeground={handoff}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
