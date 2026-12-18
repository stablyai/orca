import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight, Pause, Play } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { useShortcutKeyDetails } from '@/lib/keyboard/useShortcutLabel'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type {
  TerminalPromptQueueItem,
  TerminalPromptQueueOp,
  TerminalPromptQueueSnapshot
} from '../../../../../shared/terminal/prompt-queue/terminal-prompt-queue-contract'
import {
  promptQueueSubscriberId,
  readPromptQueuePaneUi,
  updatePromptQueue,
  updatePromptQueuePaneUi,
  usePromptQueuePaneUi,
  usePromptQueueSnapshot,
  type PromptQueuePaneUi
} from '@/runtime/terminal-prompt-queue/terminal-prompt-queue-store'
import { promptQueueRefusal, promptQueueStatusLine } from './prompt-queue-copy'
import { useReservePaneBottomSpace } from './use-reserve-pane-bottom-space'
import { QueueRow } from './TerminalPromptQueueRow'

type DockProps = {
  paneKey: string
  container: HTMLElement
  focusTerminal: () => void
}

/** A pane's prompt queue: nothing while empty and folded, one summary line while folded, the full
 *  list and input while open. Always below the terminal, never over the agent's own input line. */
export function TerminalPromptQueueDock({
  paneKey,
  container,
  focusTerminal
}: DockProps): React.JSX.Element | null {
  const snapshot = usePromptQueueSnapshot(paneKey)
  const ui = usePromptQueuePaneUi(paneKey)
  const hasQueue = !!snapshot && (snapshot.items.length > 0 || snapshot.paused !== null)
  if (!ui.open && !hasQueue && !ui.draft && !ui.edit) {
    return null
  }
  return createPortal(
    <DockBody paneKey={paneKey} snapshot={snapshot} ui={ui} focusTerminal={focusTerminal} />,
    container,
    `prompt-queue-${paneKey}`
  )
}

function DockBody({
  paneKey,
  snapshot,
  ui,
  focusTerminal
}: {
  paneKey: string
  snapshot: TerminalPromptQueueSnapshot | null
  ui: PromptQueuePaneUi
  focusTerminal: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const ref = useReservePaneBottomSpace()
  const composeRef = useRef<HTMLTextAreaElement>(null)
  const editRef = useRef<HTMLTextAreaElement>(null)
  const submitting = useRef(false)
  const [notice, setNotice] = useState<string | null>(null)
  const keybindings = useAppStoreKey('keybindings')
  const toggleKeys = useShortcutKeyDetails('terminal.togglePromptQueue')
  const items = snapshot?.items ?? []
  const pendingCount = items.filter((item) => item.state !== 'orphaned').length
  const firstPendingId = items.find((item) => item.state === 'pending')?.id
  // Another client can remove the item this window edits, or its session can end; keep the text.
  const editGone =
    ui.edit !== null &&
    !items.some((item) => item.id === ui.edit?.itemId && item.state === 'pending')

  useEffect(() => {
    if (ui.open) {
      ;(editRef.current ?? composeRef.current)?.focus()
    }
  }, [ui.open])

  useEffect(() => {
    if (!editGone) {
      return
    }
    const { edit, draft } = readPromptQueuePaneUi(paneKey)
    const text = edit?.text ?? ''
    updatePromptQueuePaneUi(paneKey, {
      edit: null,
      draft: draft && text ? `${draft}\n\n${text}` : draft || text
    })
    setNotice(promptQueueRefusal(t, 'not-found'))
  }, [editGone, paneKey, t])

  const run = async (op: TerminalPromptQueueOp): Promise<boolean> => {
    try {
      const result = await updatePromptQueue(paneKey, op)
      setNotice(result.ok ? null : promptQueueRefusal(t, result.refused))
      return result.ok
    } catch {
      setNotice(t('terminal.promptQueue.refused.failed', 'The queue did not answer. Try again.'))
      return false
    }
  }

  const close = (): void => {
    updatePromptQueuePaneUi(paneKey, { open: false })
    focusTerminal()
  }

  const onDockKeyDown = (event: React.KeyboardEvent): void => {
    const toggle = keybindingMatchesAction(
      'terminal.togglePromptQueue',
      event.nativeEvent,
      getShortcutPlatform(),
      keybindings
    )
    if (event.key === 'Escape' || toggle) {
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        close()
      }
    }
  }

  const enqueue = async (): Promise<void> => {
    const text = ui.draft
    // One submission at a time, so a double click cannot queue the same text twice.
    if (!text.trim() || submitting.current) {
      return
    }
    submitting.current = true
    // `run` settles without throwing, so the guard always lifts here.
    const ok = await run({ kind: 'enqueue', text })
    submitting.current = false
    // Text typed while the request was out is a new draft, not this one.
    if (ok && readPromptQueuePaneUi(paneKey).draft === text) {
      updatePromptQueuePaneUi(paneKey, { draft: '' })
    }
  }

  const beginEdit = async (item: TerminalPromptQueueItem): Promise<void> => {
    if (
      await run({ kind: 'begin-edit', itemId: item.id, subscriberId: promptQueueSubscriberId() })
    ) {
      updatePromptQueuePaneUi(paneKey, { edit: { itemId: item.id, text: item.text } })
      requestAnimationFrame(() => editRef.current?.focus())
    }
  }

  const finishEdit = async (save: boolean): Promise<void> => {
    const edit = ui.edit
    if (!edit) {
      return
    }
    const subscriberId = promptQueueSubscriberId()
    const ok = save
      ? await run({ kind: 'save-edit', itemId: edit.itemId, text: edit.text, subscriberId })
      : await run({ kind: 'cancel-edit', itemId: edit.itemId, subscriberId })
    // A failed cancel may not have reached the host, whose hold would then outlive a closed editor.
    if (ok) {
      updatePromptQueuePaneUi(paneKey, { edit: null })
      composeRef.current?.focus()
    }
  }

  const status = promptQueueStatusLine(t, snapshot, !ui.open && ui.edit !== null)
  const held = Boolean(snapshot?.paused) || ui.edit !== null

  return (
    <div
      ref={ref}
      className="pane-bottom-dock border-t border-border bg-background text-foreground"
      data-pane-prevent-terminal-focus=""
      data-terminal-prompt-queue=""
      onKeyDown={onDockKeyDown}
    >
      <div className="flex h-8 shrink-0 items-center gap-1.5 px-1.5 text-xs">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={ui.open}
          onClick={() => (ui.open ? close() : updatePromptQueuePaneUi(paneKey, { open: true }))}
        >
          {ui.open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
          {t('terminal.promptQueue.title', 'Prompt queue')}
          <span className="tabular-nums text-muted-foreground">{pendingCount}</span>
        </Button>
        <p
          role="status"
          className={cn(
            'min-w-0 flex-1 truncate',
            held ? 'text-foreground' : 'text-muted-foreground'
          )}
        >
          {status}
          {!ui.open && ui.draft ? ` · ${t('terminal.promptQueue.draftKept', 'draft kept')}` : ''}
        </p>
        {toggleKeys.keys.length > 0 ? (
          <ShortcutKeyCombo keys={toggleKeys.keys} size="compact" />
        ) : null}
        {snapshot ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => void run(snapshot.paused ? { kind: 'resume' } : { kind: 'pause' })}
          >
            {snapshot.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
            {snapshot.paused
              ? t('terminal.promptQueue.resume', 'Resume')
              : t('terminal.promptQueue.pause', 'Pause')}
          </Button>
        ) : null}
      </div>
      {ui.open ? (
        <div className="scrollbar-sleek min-h-0 overflow-y-auto border-t border-border/60 px-2 pt-1 pb-2">
          {items.length > 0 ? (
            <ol className="scrollbar-sleek max-h-48 overflow-y-auto">
              {items.map((item, index) => (
                <QueueRow
                  key={item.id}
                  t={t}
                  index={index}
                  item={item}
                  isFirstPending={item.id === firstPendingId}
                  editing={ui.edit?.itemId === item.id ? ui.edit : null}
                  editLocked={ui.edit !== null}
                  editRef={editRef}
                  onRemove={() => void run({ kind: 'remove', itemId: item.id })}
                  onEdit={() => void beginEdit(item)}
                  onMoveToFront={() => void run({ kind: 'move-to-front', itemId: item.id })}
                  onResolve={(outcome) =>
                    void run({ kind: 'resolve-uncertain', itemId: item.id, outcome })
                  }
                  onEditText={(text) =>
                    updatePromptQueuePaneUi(paneKey, { edit: { itemId: item.id, text } })
                  }
                  onFinishEdit={(save) => void finishEdit(save)}
                />
              ))}
            </ol>
          ) : null}
          {notice ? <p className="px-1 pt-1 text-xs text-destructive">{notice}</p> : null}
          {ui.edit ? null : (
            <div className="mt-1 flex items-end gap-2">
              <ImeTextarea
                ref={composeRef}
                rows={1}
                value={ui.draft}
                aria-label={t('terminal.promptQueue.inputLabel', 'Add to prompt queue')}
                placeholder={t(
                  'terminal.promptQueue.placeholder',
                  'Prompt or /command · Enter to queue · Shift+Enter for a new line'
                )}
                className="field-sizing-content max-h-32 min-h-8 min-w-0 flex-1 resize-none rounded-md border border-input bg-transparent px-2 py-1.5 font-mono text-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring"
                onChange={(event) =>
                  updatePromptQueuePaneUi(paneKey, { draft: event.target.value })
                }
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.shiftKey &&
                    !event.altKey &&
                    !event.metaKey &&
                    !event.ctrlKey
                  ) {
                    event.preventDefault()
                    if (!event.repeat) {
                      void enqueue()
                    }
                  }
                }}
              />
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={!ui.draft.trim()}
                onClick={() => void enqueue()}
              >
                {t('terminal.promptQueue.add', 'Add')}
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  )
}
