// @protected-copy
import type { ReactNode } from 'react'
import {
  ArrowDownToLine,
  ArrowUpToLine,
  Clock,
  Ellipsis,
  MoveDown,
  MoveUp,
  Play,
  Trash2
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { IpynbCellKind } from '@/lib/editor/notebook/ipynb-parse'

const CELL_KINDS: readonly IpynbCellKind[] = ['code', 'markdown', 'raw']

function cellKindLabel(kind: IpynbCellKind, t: Translate = translate): string {
  return kind === 'code'
    ? t('auto.components.editor.IpynbViewer.7005960d73', 'Code')
    : kind === 'markdown'
      ? t('auto.components.editor.IpynbViewer.1833dbbc43', 'Markdown')
      : t('auto.components.editor.IpynbViewer.3e4cbf15ea', 'Raw')
}

export function IpynbToolbarButton({
  label,
  disabled = false,
  disabledReason,
  shortcut,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  /** Shown instead of the label while disabled, so the user learns why. */
  disabledReason?: string
  shortcut?: ShortcutKeyComboDetails
  onClick: () => void
  children: ReactNode
}): React.JSX.Element {
  const reason = disabled ? disabledReason : undefined
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Why the span: a disabled button gets no pointer or focus events, so its tooltip never opens. */}
        {reason ? (
          <span tabIndex={0} aria-label={reason} className="inline-flex">
            {button}
          </span>
        ) : (
          button
        )}
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        <span className="flex items-center gap-2">
          <span>{reason ?? label}</span>
          {shortcut && shortcut.keys.length > 0 ? (
            <ShortcutKeyCombo keys={shortcut.keys} doubleTap={shortcut.doubleTap} />
          ) : null}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

export type IpynbRunState = 'idle' | 'queued' | 'running'

/** Reserve a fixed count and run-button slot so hover/focus does not shift the cell. */
export function IpynbRunPrompt({
  executionCount,
  state,
  duration,
  onRun
}: {
  executionCount: number | null
  state: IpynbRunState
  duration: string | null
  onRun: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center">
      {/* Match the first code line’s height to align its count. */}
      <span className="flex h-5 items-center font-mono text-[11px] text-muted-foreground">
        [{state === 'idle' ? (executionCount ?? ' ') : '*'}]
      </span>
      {/* Retain the hidden run slot to prevent layout shifts on reveal. */}
      <div
        className={cn(
          state === 'idle' && 'invisible group-focus-within:visible group-hover:visible'
        )}
      >
        <IpynbToolbarButton
          label={t('auto.components.editor.IpynbViewer.859bf9fc21', 'Run cell')}
          disabled={state !== 'idle'}
          onClick={onRun}
        >
          {state === 'running' ? <LoadingSpinner /> : state === 'queued' ? <Clock /> : <Play />}
        </IpynbToolbarButton>
      </div>
      {duration ? (
        <span className="font-mono text-[10px] text-muted-foreground">{duration}</span>
      ) : null}
    </div>
  )
}

export function IpynbCellToolbar({
  kind,
  canEdit,
  canDelete,
  index,
  canMoveDown,
  onKindChange,
  onInsert,
  onMove,
  onDelete
}: {
  kind: IpynbCellKind
  canEdit: boolean
  canDelete: boolean
  index: number
  canMoveDown: boolean
  onKindChange: (index: number, kind: IpynbCellKind) => void
  onInsert: (index: number, kind: IpynbCellKind) => void
  onMove: (index: number, direction: -1 | 1) => void
  onDelete: (index: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="absolute -top-2 right-1 z-10 flex items-center rounded-md border border-border bg-background opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">
      <IpynbToolbarButton
        label={t('auto.components.editor.IpynbViewer.fd8ac707bc', 'Move cell up')}
        disabled={index === 0}
        onClick={() => onMove(index, -1)}
      >
        <MoveUp />
      </IpynbToolbarButton>
      <IpynbToolbarButton
        label={t('auto.components.editor.IpynbViewer.27e064e2db', 'Move cell down')}
        disabled={!canMoveDown}
        onClick={() => onMove(index, 1)}
      >
        <MoveDown />
      </IpynbToolbarButton>
      <IpynbToolbarButton
        label={t('auto.components.editor.IpynbViewer.781abd6926', 'Delete cell')}
        disabled={!canDelete}
        onClick={() => onDelete(index)}
      >
        <Trash2 />
      </IpynbToolbarButton>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={t('auto.components.editor.IpynbViewer.8dbe39a152', 'More cell actions')}
              >
                <Ellipsis />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.editor.IpynbViewer.8dbe39a152', 'More cell actions')}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            // An inserted cell already has the cursor.
            if (document.activeElement?.closest('[data-ipynb-cells] .monaco-editor')) {
              event.preventDefault()
            }
          }}
        >
          <DropdownMenuItem onSelect={() => onInsert(index, 'code')}>
            <ArrowUpToLine />
            {t('auto.components.editor.IpynbViewer.53b839b8a0', 'Insert code cell above')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onInsert(index + 1, 'code')}>
            <ArrowDownToLine />
            {t('auto.components.editor.IpynbViewer.b4208cad7e', 'Insert code cell below')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onInsert(index, 'markdown')}>
            <ArrowUpToLine />
            {t('auto.components.editor.IpynbViewer.ffc1ac2699', 'Insert markdown cell above')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onInsert(index + 1, 'markdown')}>
            <ArrowDownToLine />
            {t('auto.components.editor.IpynbViewer.b42f6a9547', 'Insert markdown cell below')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>
            {t('auto.components.editor.IpynbViewer.fa8fd99cf1', 'Cell type')}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={kind}
            onValueChange={(value) => {
              if (!canEdit) {
                return
              }
              const nextKind = CELL_KINDS.find((candidate) => candidate === value)
              if (nextKind) {
                onKindChange(index, nextKind)
              }
            }}
          >
            {CELL_KINDS.map((candidate) => (
              <DropdownMenuRadioItem key={candidate} value={candidate} disabled={!canEdit}>
                {cellKindLabel(candidate, t)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
