import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  ChevronDown,
  FolderGit2,
  GitBranch,
  History,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  Play,
  RefreshCw,
  Server,
  Trash2,
  X
} from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { agentLabel } from '../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type {
  ArchivedWorktreeChatMessage,
  ArchivedWorktreeChatResumeTargetMode,
  ArchivedWorktreeChatTranscriptReadResult
} from '../../../../shared/archived-worktree-chats/archived-worktree-chat-types'
import { useArchivedWorktreeChatsStore } from './archived-worktree-chats-store'
import {
  continueArchivedWorktreeChat,
  getArchivedChatTargetAvailability
} from './archived-chat-resume'
import { ArchivedChatMessageCard } from './ArchivedChatMessageCard'

export default function ArchivedWorktreeChatPreviewDialog(): React.JSX.Element | null {
  const t = useTranslate()
  const previewEntryId = useArchivedWorktreeChatsStore((s) => s.previewEntryId)
  const entry = useArchivedWorktreeChatsStore((s) =>
    previewEntryId ? (s.entries.find((item) => item.id === previewEntryId) ?? null) : null
  )
  const closePreview = useArchivedWorktreeChatsStore((s) => s.closePreview)
  const removeEntry = useArchivedWorktreeChatsStore((s) => s.removeEntry)

  const [isWide, setIsWide] = useState(false)
  const [loading, setLoading] = useState(false)
  const [resuming, setResuming] = useState(false)
  const [transcript, setTranscript] = useState<ArchivedWorktreeChatTranscriptReadResult | null>(
    null
  )
  const [reloadNonce, setReloadNonce] = useState(0)
  const [renderedAt] = useState(() => Date.now())

  const loadTranscript = useCallback(async () => {
    if (!entry) {
      return
    }
    const bridge = window.api?.archivedWorktreeChats
    if (!bridge) {
      const messages: ArchivedWorktreeChatMessage[] = []
      if (entry.fallbackPreview?.firstUserPrompt) {
        messages.push({
          id: 'fallback-u',
          role: 'user',
          text: entry.fallbackPreview.firstUserPrompt
        })
      }
      if (entry.fallbackPreview?.lastAssistantExcerpt) {
        messages.push({
          id: 'fallback-a',
          role: 'assistant',
          text: entry.fallbackPreview.lastAssistantExcerpt
        })
      }
      setTranscript({ source: 'fallback', messages, notice: 'source-unavailable' })
      return
    }
    setLoading(true)
    try {
      const result = await bridge.readTranscript({
        executionHostId: entry.executionHostId,
        agent: entry.agent,
        providerSessionId: entry.providerSessionId,
        orcaJournalSessionId: entry.orcaJournalSessionId,
        transcriptFilePath: entry.transcriptFilePath,
        fallbackPreview: entry.fallbackPreview
      })
      setTranscript(result)
    } catch (error) {
      setTranscript({
        source: 'fallback',
        messages: [],
        notice: 'source-unavailable',
        error: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setLoading(false)
    }
  }, [entry])

  useEffect(() => {
    if (!entry) {
      setTranscript(null)
      return
    }
    void loadTranscript()
  }, [entry, loadTranscript, reloadNonce])

  const availability = useMemo(
    () => (entry ? getArchivedChatTargetAvailability(entry) : null),
    [entry]
  )

  const handleContinue = useCallback(
    async (mode: ArchivedWorktreeChatResumeTargetMode) => {
      if (!entry || resuming) {
        return
      }
      setResuming(true)
      try {
        await continueArchivedWorktreeChat(entry, mode, {
          preloadedMessages: transcript?.messages
        })
      } finally {
        setResuming(false)
      }
    },
    [entry, resuming, transcript?.messages]
  )

  if (!entry || !availability) {
    return null
  }

  const parsedHost = parseExecutionHostId(entry.executionHostId)
  const isRemoteHost = parsedHost !== null && parsedHost.id !== LOCAL_EXECUTION_HOST_ID
  const archivedAgo = formatUiRelativeTime(entry.archivedAt - renderedAt)

  return (
    <Dialog open onOpenChange={(open) => !open && closePreview()}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className={cn(
          'flex flex-col gap-0 overflow-hidden p-0 transition-[max-width,height] duration-150',
          isWide ? 'h-[92vh] sm:max-w-[96vw]' : 'h-[min(82vh,760px)] sm:max-w-4xl'
        )}
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted/50">
                <AgentTypeIcon agentType={entry.agent} size={15} />
              </span>
              <DialogTitle className="truncate text-base font-semibold text-foreground">
                {entry.title}
              </DialogTitle>
              <span className="shrink-0 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                {agentLabel(entry.agent)}
              </span>
              {entry.lastResumedAt ? (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                  <History className="size-3" />
                  {t('archivedWorktreeChats.sidebar.resumedBadge', 'Resumed')}
                </span>
              ) : null}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-mono">
                <GitBranch className="size-3.5 shrink-0" />
                {entry.originBranch ?? entry.originWorktreeName}
              </span>
              <span>
                {t('archivedWorktreeChats.preview.archivedAt', 'Archived {{time}}', {
                  time: archivedAgo
                })}
              </span>
              {isRemoteHost ? (
                <span className="inline-flex items-center gap-1 font-mono">
                  <Server className="size-3.5 shrink-0" />
                  {entry.executionHostId}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <div className="inline-flex items-center">
              <Button
                type="button"
                size="sm"
                disabled={resuming || !availability.canUseNewWorktree}
                onClick={() => void handleContinue('new-worktree')}
                className="rounded-r-none"
              >
                {resuming ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <MessageSquarePlus className="size-4" />
                )}
                {t('archivedWorktreeChats.preview.continueChat', 'Continue chat')}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    disabled={resuming}
                    aria-label={t(
                      'archivedWorktreeChats.preview.continueOptions',
                      'Choose continue destination'
                    )}
                    className="rounded-l-none border-l border-primary-foreground/20 px-2"
                  >
                    <ChevronDown className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuItem
                    disabled={!availability.canUseNewWorktree}
                    onSelect={() => void handleContinue('new-worktree')}
                  >
                    <GitBranch className="size-4" />
                    <div className="flex flex-col">
                      <span>
                        {t(
                          'archivedWorktreeChats.resume.inNewWorktreeDefault',
                          'In new worktree (default)'
                        )}
                      </span>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!availability.canUsePrimaryWorktree}
                    onSelect={() => void handleContinue('primary-worktree')}
                  >
                    <FolderGit2 className="size-4" />
                    <div className="flex flex-col">
                      <span>
                        {t(
                          'archivedWorktreeChats.resume.inPrimaryWorkspace',
                          'In primary workspace'
                        )}
                      </span>
                      {availability.primaryWorktreeDisabledReason ? (
                        <span className="text-2xs text-muted-foreground">
                          {availability.primaryWorktreeDisabledReason}
                        </span>
                      ) : null}
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!availability.canUseCurrentWorktree}
                    onSelect={() => void handleContinue('current-worktree')}
                  >
                    <Play className="size-4" />
                    <div className="flex flex-col">
                      <span>
                        {t('archivedWorktreeChats.resume.inCurrentWorktree', 'In current worktree')}
                      </span>
                      {availability.currentWorktreeDisabledReason ? (
                        <span className="text-2xs text-muted-foreground">
                          {availability.currentWorktreeDisabledReason}
                        </span>
                      ) : null}
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => removeEntry(entry.id)}
                  aria-label={t(
                    'archivedWorktreeChats.menu.removeFromArchive',
                    'Remove from archive'
                  )}
                >
                  <Trash2 className="size-4 text-muted-foreground" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('archivedWorktreeChats.menu.removeFromArchive', 'Remove from archive')}
              </TooltipContent>
            </Tooltip>

            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setIsWide((prev) => !prev)}
                  aria-label={
                    isWide
                      ? t('archivedWorktreeChats.preview.exitWide', 'Default width')
                      : t('archivedWorktreeChats.preview.enterWide', 'Expand width')
                  }
                >
                  {isWide ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {isWide
                  ? t('archivedWorktreeChats.preview.exitWide', 'Default width')
                  : t('archivedWorktreeChats.preview.enterWide', 'Expand width')}
              </TooltipContent>
            </Tooltip>

            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('auto.components.ui.dialog.f26c4baeda', 'Close')}
              >
                <X className="size-4" />
              </Button>
            </DialogClose>
          </div>
        </div>

        <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t('archivedWorktreeChats.preview.loading', 'Loading conversation history…')}
            </div>
          ) : (
            <div className="space-y-3">
              {transcript?.source === 'fallback' ? (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="mt-0.5 size-4 shrink-0" />
                    <span>
                      {transcript.notice === 'remote-host-fallback'
                        ? t(
                            'archivedWorktreeChats.preview.remoteFallbackNotice',
                            'Full history lives on the remote host. Showing saved summary preview.'
                          )
                        : t(
                            'archivedWorktreeChats.preview.localFallbackNotice',
                            'Original conversation file is unavailable. Showing saved summary preview.'
                          )}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => setReloadNonce((n) => n + 1)}
                  >
                    <RefreshCw className="size-3" />
                    {t('archivedWorktreeChats.preview.retry', 'Retry')}
                  </Button>
                </div>
              ) : null}

              {transcript && transcript.messages.length > 0 ? (
                transcript.messages.map((message) => (
                  <ArchivedChatMessageCard key={message.id} message={message} />
                ))
              ) : (
                <div className="flex h-40 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
                  <p>
                    {t(
                      'archivedWorktreeChats.preview.empty',
                      'No archived messages could be loaded for this conversation.'
                    )}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-border bg-muted/20 px-5 py-2 text-xs text-muted-foreground">
          <span>
            {t(
              'archivedWorktreeChats.preview.readOnlyFooter',
              'Read-only archive preview. Continuing keeps this archive entry.'
            )}
          </span>
          {transcript && transcript.messages.length > 0 ? (
            <span className="tabular-nums">
              {t('archivedWorktreeChats.preview.messageCount', '{{count}} message(s)', {
                count: transcript.messages.length
              })}
            </span>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
