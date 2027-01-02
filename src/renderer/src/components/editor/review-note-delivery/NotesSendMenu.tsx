import { includeMarkdownReviewExcerpts } from '@/lib/editor/markdown/review-notes/markdown-review-notes-setting'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import {
  readOwnedDiffComments,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { Send } from 'lucide-react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import type { AgentSendPopoverTargetMode } from '@/store/slices/ui/ui-slice-contract-core'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { DropdownMenuLateItemsFocus } from '@/components/ui/dropdown-menu-late-items-focus'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { SendNotesButton, type SendNotesButtonSize } from './SendNotesButton'
import { useNotesPlacement } from './notes-placement-workspace'
import { resolveMovedAgentPath } from './notes-agent-checkout'
import type { PromptForAgent } from '@/lib/agent-session/messaging/notes-send-agent-targets'

const ReviewNotesSendMenuContent = lazy(() =>
  import('./ReviewNotesSendMenuContent').then((module) => ({
    default: module.ReviewNotesSendMenuContent
  }))
)
import type { DiffCommentDeliverySnapshot } from '@/store/slices/diff-comments/create-diff-comments-slice'
import {
  diffCommentSendKey,
  holdNotesForSend,
  isNoteInFlight
} from '@/store/slices/diff-comments/notes-send-in-flight'
import { useNotesInFlightVersion } from '@/components/notes/delivery/use-notes-in-flight-version'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { preventAgentSendTargetOutsideDismiss } from '@/components/browser-pane/annotate/delivery/prevent-agent-send-target-outside-dismiss'

function enabledSendTooltip(t: Translate = translate): string {
  return t('auto.components.editor.NotesSendMenu.sendNotesToAgent', 'Send notes to an agent')
}

export type NotesSendMenuScope<TNote> = {
  id: string
  label: string
  notes: readonly TNote[]
  /** The prompt for the notes this send carries: notes another send holds are left out. */
  formatPrompt: (notes: readonly TNote[], includeExcerpts: boolean) => string
}

type SendableNotesScope<TNote> = NotesSendMenuScope<TNote>

// Formatting is deferred to the open menu: closed menus re-render on every note change.
function scopePrompt<TNote extends DiffCommentDeliverySnapshot>(
  scope: SendableNotesScope<TNote>,
  includeExcerpts: boolean,
  toAgentPath?: (filePath: string) => string
): string {
  const notes = toAgentPath
    ? scope.notes.map((note) => ({ ...note, filePath: toAgentPath(note.filePath) }))
    : scope.notes
  return notes.length > 0 ? scope.formatPrompt(notes, includeExcerpts) : ''
}

type NotesSendMenuProps<TNote> = {
  /** The copy the notes were read from; null while it is unknown, which disables Send without a message. */
  owner: DiffCommentOwner | null
  worktreeId: string
  groupId: string
  modeIdParts: readonly string[]
  scopes: readonly NotesSendMenuScope<TNote>[]
  defaultScopeId?: string
  source?: AgentSendPopoverTargetMode['source']
  targetModeLabel?: string
  triggerClassName?: string
  disabledTooltip?: string
  iconClassName?: string
  align?: 'start' | 'center' | 'end'
  /**
   * The shared "Send N notes" trigger. Count, Sending… and the opened send all come from the
   * requested scope (defaultScopeId); it is hidden when that scope has nothing to send.
   */
  batchTrigger?: { size?: SendNotesButtonSize; flush?: boolean }
  /** Rendered at the bottom of the menu, e.g. Copy and Clear. */
  menuFooter?: React.ReactNode
  // Drive exactly one mounted instance with each keyboard-open nonce.
  openRequestNonce?: number | null
  // Check expiry on the opening commit; render clocks can lag or freeze.
  openRequestExpiresAt?: number | null
  onClaimOpenRequest?: () => boolean
  onDelivered: (notes: readonly TNote[]) => void
}

function buildNotesSendTargetModeId(modeIdParts: readonly string[]): string {
  // Length prefixes preserve target boundaries when paths or IDs contain separators.
  return `note-send:${modeIdParts.map((part) => `${part.length}:${part}`).join('|')}`
}

export function NotesSendMenu<TNote extends DiffCommentDeliverySnapshot>({
  owner,
  worktreeId,
  groupId,
  modeIdParts,
  scopes,
  defaultScopeId,
  source = 'diff-notes',
  targetModeLabel,
  triggerClassName,
  disabledTooltip,
  iconClassName = 'size-3.5',
  align = 'end',
  batchTrigger,
  menuFooter,
  openRequestNonce = null,
  openRequestExpiresAt = null,
  onClaimOpenRequest,
  onDelivered
}: NotesSendMenuProps<TNote>): React.JSX.Element | null {
  const t = useTranslate()
  const [sendMenuOpen, setSendMenuOpen] = useState(false)
  const sendMenuMounted = useLatchedOpen(sendMenuOpen)
  const targetModeId = useMemo(() => buildNotesSendTargetModeId(modeIdParts), [modeIdParts])
  const ownsTargetMode = useAppStateValue((s) => s.agentSendPopoverTargetMode?.id === targetModeId)
  const inFlightVersion = useNotesInFlightVersion()
  const sendableScopes = useMemo<SendableNotesScope<TNote>[]>(
    () =>
      recomputeOn([inFlightVersion], () =>
        scopes.map((scope) => ({
          ...scope,
          notes: owner
            ? scope.notes.filter((note) => !isNoteInFlight(diffCommentSendKey(owner, note)))
            : []
        }))
      ),
    [inFlightVersion, owner, scopes]
  )
  const enabledScopes = useMemo(
    () => sendableScopes.filter((scope) => scope.notes.length > 0),
    [sendableScopes]
  )
  const defaultScope = useMemo(() => {
    const requested = enabledScopes.find((scope) => scope.id === defaultScopeId)
    return requested ?? enabledScopes[0] ?? null
  }, [defaultScopeId, enabledScopes])
  // Batch triggers never fall back to another scope: a held file must not open the all-notes send.
  const requestedScope = batchTrigger
    ? (sendableScopes.find((scope) => scope.id === defaultScopeId) ?? sendableScopes[0] ?? null)
    : null
  const requestedExisting = batchTrigger
    ? (scopes.find((scope) => scope.id === requestedScope?.id)?.notes.length ?? 0)
    : 0
  const primaryScope = batchTrigger
    ? requestedScope && requestedScope.notes.length > 0
      ? requestedScope
      : null
    : defaultScope
  const hasDeliverableNotes = batchTrigger ? primaryScope !== null : enabledScopes.length > 0
  // Notes only on their way to an agent are not sent yet.
  const disabledReason = !owner
    ? undefined
    : scopes.some((scope) => scope.notes.length > 0)
      ? t('components.native-chat.question.sending', 'Sending…')
      : (disabledTooltip ??
        t('auto.components.editor.NotesSendMenu.allNotesSent', 'All notes sent'))

  const markDelivered = useCallback(
    (notes: readonly TNote[]) => {
      onDelivered(notes)
    },
    [onDelivered]
  )
  const holdInFlight = useCallback(
    (notes: readonly TNote[]) => (delivered: Promise<unknown>) =>
      holdNotesForSend(
        owner ? notes.map((note) => diffCommentSendKey(owner, note)) : [],
        delivered,
        () => markDelivered(notes)
      ),
    [markDelivered, owner]
  )

  const canSendNotes = useCallback(
    (notes: readonly TNote[]) => () => {
      if (!owner || notes.length === 0) {
        return false
      }
      const current = readOwnedDiffComments(useAppStore.getState(), owner)
      // A prepared prompt still names the old file. Only a send already handed off follows a rename.
      const pendingPaths = new Map(
        current
          ?.filter((note) => !note.sentAt)
          .map((note) => [diffCommentSendKey(owner, note), note.filePath])
      )
      return notes.every((note) => {
        const key = diffCommentSendKey(owner, note)
        return pendingPaths.get(key) === note.filePath && !isNoteInFlight(key)
      })
    },
    [owner]
  )

  const promptForMovedAgent = useCallback(
    (scope: SendableNotesScope<TNote> | null): PromptForAgent =>
      (agent) => {
        const state = useAppStore.getState()
        const toAgentPath = resolveMovedAgentPath(state, worktreeId, agent)
        return (
          scope &&
          toAgentPath &&
          scopePrompt(scope, includeMarkdownReviewExcerpts(state.settings), toAgentPath)
        )
      },
    [worktreeId]
  )

  const openTargetMode = useCallback(
    (scope: SendableNotesScope<TNote>) => {
      if (scope.notes.length === 0) {
        return
      }
      useAppStore.getState().openAgentSendPopoverTargetMode({
        id: targetModeId,
        worktreeId,
        source,
        // Keep the chosen scope, but respect settings broadcasts while the picker is open.
        prompt: () =>
          scopePrompt(scope, includeMarkdownReviewExcerpts(useAppStore.getState().settings)),
        promptForAgent: promptForMovedAgent(scope),
        label: targetModeLabel ?? scope.label,
        launchSource: 'notes_send',
        canSendPrompt: canSendNotes(scope.notes),
        onPromptDelivered: () => markDelivered(scope.notes),
        onPromptHandedOff: holdInFlight(scope.notes)
      })
    },
    [
      canSendNotes,
      holdInFlight,
      markDelivered,
      promptForMovedAgent,
      source,
      targetModeId,
      targetModeLabel,
      worktreeId
    ]
  )

  const handleOpenChange = useCallback(
    (open: boolean) => {
      setSendMenuOpen(open)
      if (open) {
        if (primaryScope) {
          openTargetMode(primaryScope)
        }
      } else {
        useAppStore.getState().closeAgentSendPopoverTargetMode(targetModeId)
      }
    },
    [primaryScope, openTargetMode, targetModeId]
  )

  const effectiveSendMenuOpen = sendMenuOpen && ownsTargetMode
  const placement = useNotesPlacement(worktreeId, sendMenuMounted, sendMenuOpen)
  const includeExcerpts = useAppStoreKeyWhen(
    effectiveSendMenuOpen,
    'settings',
    includeMarkdownReviewExcerpts,
    true
  )
  const openPrompts = useMemo(
    () =>
      effectiveSendMenuOpen
        ? new Map(sendableScopes.map((scope) => [scope.id, scopePrompt(scope, includeExcerpts)]))
        : null,
    [effectiveSendMenuOpen, includeExcerpts, sendableScopes]
  )
  const placementFor = (scope: SendableNotesScope<TNote> | null) =>
    placement && {
      workspaceId: placement.workspaceId,
      takesNewAgents: placement.takesNewAgents,
      prompt:
        effectiveSendMenuOpen && scope
          ? scopePrompt(scope, includeExcerpts, placement.toAgentPath)
          : ''
    }
  if (sendMenuOpen && !ownsTargetMode) {
    // Clear stale local open state before painting another target’s menu.
    setSendMenuOpen(false)
  }

  useEffect(
    () => () => {
      useAppStore.getState().closeAgentSendPopoverTargetMode(targetModeId)
    },
    [targetModeId]
  )

  const batchHidden = Boolean(batchTrigger) && (!owner || requestedExisting === 0)
  useEffect(() => {
    // A send primed before the last note went away must not stay pickable from the sidebar.
    if (batchHidden) {
      useAppStore.getState().closeAgentSendPopoverTargetMode(targetModeId)
    }
  }, [batchHidden, targetModeId])

  useEffect(() => {
    if (openRequestNonce == null || !onClaimOpenRequest) {
      return
    }
    let cancelled = false
    // Let mount effects settle so Strict Mode replay cannot dismiss a newly opened picker.
    queueMicrotask(() => {
      if (cancelled || !onClaimOpenRequest()) {
        return
      }
      // Consume even expired or undeliverable requests so a later mount cannot reopen them.
      const expired = openRequestExpiresAt != null && Date.now() >= openRequestExpiresAt
      if (!expired && hasDeliverableNotes && primaryScope) {
        handleOpenChange(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [
    openRequestNonce,
    openRequestExpiresAt,
    hasDeliverableNotes,
    primaryScope,
    handleOpenChange,
    onClaimOpenRequest
  ])

  // Unknown owner: whether the notes are held cannot be told yet, so show nothing.
  if (batchHidden) {
    return null
  }

  const trigger = batchTrigger ? (
    <DropdownMenuTrigger asChild>
      <SendNotesButton
        count={requestedScope?.notes.length ?? 0}
        sending={!hasDeliverableNotes}
        size={batchTrigger.size}
        flush={batchTrigger.flush}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
      />
    </DropdownMenuTrigger>
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              'inline-flex items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground',
              triggerClassName
            )}
            disabled={!hasDeliverableNotes}
            aria-description={hasDeliverableNotes ? undefined : disabledReason}
            aria-label={enabledSendTooltip(t)}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <Send className={iconClassName} />
          </button>
        </DropdownMenuTrigger>
      </TooltipTrigger>
      {hasDeliverableNotes || disabledReason ? (
        <TooltipContent side="bottom" sideOffset={6}>
          {hasDeliverableNotes ? enabledSendTooltip(t) : disabledReason}
        </TooltipContent>
      ) : null}
    </Tooltip>
  )

  return (
    <DropdownMenu modal={false} open={effectiveSendMenuOpen} onOpenChange={handleOpenChange}>
      {trigger}
      {sendMenuMounted ? (
        <DropdownMenuContent
          align={align}
          className="min-w-[220px]"
          onInteractOutside={preventAgentSendTargetOutsideDismiss}
          onPointerDownOutside={preventAgentSendTargetOutsideDismiss}
        >
          {scopes.length > 1 ? (
            <>
              <DropdownMenuLabel>
                {t('auto.components.editor.NotesSendMenu.44dc5e60a6', 'Send notes')}
              </DropdownMenuLabel>
              {sendableScopes.map((scope) => (
                <DropdownMenuSub key={scope.id}>
                  <DropdownMenuSubTrigger
                    disabled={scope.notes.length === 0}
                    className="[&>svg:last-child]:ml-0"
                    onPointerEnter={() => openTargetMode(scope)}
                    onFocus={() => openTargetMode(scope)}
                  >
                    <NoteScopeMenuRow label={scope.label} count={scope.notes.length} />
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent className="min-w-[180px]">
                    <Suspense fallback={null}>
                      <ReviewNotesSendMenuContent
                        worktreeId={worktreeId}
                        groupId={groupId}
                        prompt={openPrompts?.get(scope.id) ?? ''}
                        promptForAgent={promptForMovedAgent(scope)}
                        placement={placementFor(scope)}
                        promptDelivery="submit-after-ready"
                        launchSource="notes_send"
                        canSendPrompt={canSendNotes(scope.notes)}
                        onPromptDelivered={() => markDelivered(scope.notes)}
                        onPromptHandedOff={holdInFlight(scope.notes)}
                      />
                      <DropdownMenuLateItemsFocus />
                    </Suspense>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              ))}
            </>
          ) : (
            <Suspense fallback={null}>
              <ReviewNotesSendMenuContent
                worktreeId={worktreeId}
                groupId={groupId}
                prompt={(defaultScope && openPrompts?.get(defaultScope.id)) ?? ''}
                promptForAgent={promptForMovedAgent(defaultScope)}
                placement={placementFor(defaultScope)}
                promptDelivery="submit-after-ready"
                launchSource="notes_send"
                canSendPrompt={canSendNotes(defaultScope?.notes ?? [])}
                onPromptDelivered={() => {
                  if (defaultScope) {
                    markDelivered(defaultScope.notes)
                  }
                }}
                onPromptHandedOff={holdInFlight(defaultScope?.notes ?? [])}
              />
              <DropdownMenuLateItemsFocus />
            </Suspense>
          )}
          {menuFooter}
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  )
}

function NoteScopeMenuRow({ label, count }: { label: string; count: number }): React.JSX.Element {
  return (
    <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
      <span className="truncate">{label}</span>
      <span className="text-[11px] tabular-nums text-muted-foreground">{count}</span>
    </span>
  )
}
