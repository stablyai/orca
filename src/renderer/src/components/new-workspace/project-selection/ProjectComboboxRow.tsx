import { Checkbox } from '@/components/ui/checkbox'
import React from 'react'
import { Check, FolderOpen, MessageCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { FilePathCursorTooltip } from '@/components/file-actions/file-path-cursor-tooltip'
import { RepoBadgeMark } from '@/components/repo/RepoBadgeLabel'
import { RepoMark } from '@/components/repo/RepoMark'
import { cn } from '@/lib/class-names'
import type { NewWorkspaceProjectOption } from '@/lib/workspace/creation/new-workspace-project-options'
import { splitPathHeadForElision } from '@/lib/path-display/path-head-elision'
import { COMBOBOX_MENU_ROW } from '../type-ahead/type-ahead-combobox-styles'
import { translateProjectOptionDetail } from './project-combobox-localized-copy'

/** Identity mark shared by the field and every row, so a project reads the same in both. */
export function ProjectOptionMark({
  option
}: {
  option: NewWorkspaceProjectOption
}): React.JSX.Element {
  if (option.kind === 'project-group') {
    return <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
  }
  const markRepo = option.iconRepo ?? option.repo
  return markRepo ? <RepoMark repo={markRepo} /> : <RepoBadgeMark color={option.badgeColor} />
}

function MatchedText({
  text,
  hits,
  className
}: {
  text: string
  hits: readonly number[]
  className?: string
}): React.JSX.Element {
  const marks = new Set(hits)
  if (marks.size === 0) {
    return <span className={cn('min-w-0 truncate', className)}>{text}</span>
  }
  // Translate UTF-16 offsets while rendering code points so astral glyphs do not shift marks.
  let codeUnit = 0
  return (
    <span className={cn('min-w-0 truncate', className)}>
      {[...text].map((char) => {
        const index = codeUnit
        codeUnit += char.length
        return marks.has(index) ? (
          <mark
            key={`${index}-${char}`}
            className="bg-transparent p-0 font-semibold text-foreground underline decoration-ring underline-offset-2"
          >
            {char}
          </mark>
        ) : (
          char
        )
      })}
    </span>
  )
}

/** Keep the final two path segments when narrowing so sibling projects remain distinguishable. */
export function ProjectOptionDetail({
  detail,
  hits,
  className
}: {
  detail: string
  hits?: readonly number[]
  className?: string
}): React.JSX.Element {
  const displayDetail = translateProjectOptionDetail(detail)
  const displayHits = displayDetail === detail ? hits : undefined
  const ranges = displayHits?.map((index) => ({ start: index, end: index + 1 }))
  const split = splitPathHeadForElision(displayDetail, ranges)
  if (!split) {
    return (
      <span className={cn('min-w-0 truncate', className)}>
        {displayHits ? <MatchedText text={displayDetail} hits={displayHits} /> : displayDetail}
      </span>
    )
  }
  return (
    <span className={cn('flex min-w-0 items-baseline overflow-hidden', className)}>
      <span className="min-w-0 shrink-[999] truncate">{split.head}</span>
      <span className="min-w-0 shrink truncate">
        {split.tailRanges.length > 0 ? (
          <MatchedText text={split.tail} hits={split.tailRanges.map((range) => range.start)} />
        ) : (
          split.tail
        )}
      </span>
    </span>
  )
}

export function ProjectOptionRow({
  option,
  nameHits,
  detailHits,
  armed,
  current,
  trailing,
  ambiguous,
  optionId,
  onArm,
  onCommit
}: {
  option: NewWorkspaceProjectOption
  nameHits: readonly number[]
  detailHits: readonly number[]
  armed: boolean
  current: boolean
  trailing?: React.ReactNode
  ambiguous: boolean
  optionId: string | undefined
  onArm: () => void
  onCommit: () => void
}): React.JSX.Element {
  const displayDetail = translateProjectOptionDetail(option.detail)
  const showDetail = Boolean(displayDetail) && (ambiguous || detailHits.length > 0)
  const row = (
    <div
      role="option"
      id={optionId}
      aria-selected={current}
      data-armed={armed || undefined}
      data-current={current ? 'true' : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={onArm}
      onClick={onCommit}
      className={cn(
        COMBOBOX_MENU_ROW,
        'min-h-8 py-2',
        showDetail && 'items-start',
        armed && 'bg-accent text-accent-foreground',
        current && !armed && 'bg-accent/60'
      )}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
        <ProjectOptionMark option={option} />
      </span>
      {showDetail ? (
        <span className="flex min-w-0 flex-1 flex-col">
          <MatchedText
            text={option.displayName}
            hits={nameHits}
            className={current ? 'font-medium' : undefined}
          />
          <ProjectOptionDetail
            detail={option.detail}
            hits={detailHits}
            className={cn(
              'text-xs leading-4',
              ambiguous ? 'text-foreground/80' : 'text-muted-foreground'
            )}
          />
        </span>
      ) : (
        <MatchedText
          text={option.displayName}
          hits={nameHits}
          className={cn('flex-1', current && 'font-medium')}
        />
      )}
      {trailing}
    </div>
  )

  return displayDetail ? (
    <FilePathCursorTooltip path={displayDetail}>{row}</FilePathCursorTooltip>
  ) : (
    row
  )
}

export function ChatOption({
  current,
  shortcut,
  armed,
  listId,
  onArm,
  onChoose
}: {
  current: boolean
  shortcut: React.ReactNode
  armed: boolean
  listId: string
  onArm: () => void
  onChoose: () => void
}) {
  const t = useTranslate()
  return (
    <div
      role="option"
      id={armed ? `${listId}-armed` : undefined}
      aria-selected={current}
      data-armed={armed || undefined}
      data-current={current || undefined}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={onArm}
      onClick={onChoose}
      className={cn(COMBOBOX_MENU_ROW, 'min-h-8 py-2', armed && 'bg-accent text-accent-foreground')}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
        <MessageCircle className="size-3.5" />
      </span>
      <span className="flex-1">{t('agentPicker.surfaceChat', 'Chat')}</span>
      {shortcut}
      {current ? <Check className="size-3.5" /> : null}
    </div>
  )
}

export type ProjectMenuTrigger = {
  label: string
  searchHint: React.ReactNode
  shortcut: (id: string | null) => React.ReactNode
  recentIds?: readonly string[]
  sidebarOrder?: readonly NewWorkspaceProjectOption[]
  onFollowSidebarChange?: (checked: boolean) => void
  onChat?: () => void
  chatSelected: boolean
}

export function ProjectOrderCheckbox({
  buttonRef,
  checked,
  onChange,
  inputRef,
  triggerRef,
  close
}: {
  buttonRef: React.Ref<HTMLButtonElement>
  checked: boolean
  onChange: (checked: boolean) => void
  inputRef: React.RefObject<HTMLInputElement | null>
  triggerRef: React.RefObject<HTMLButtonElement | null>
  close: () => void
}) {
  const t = useTranslate()
  return (
    <label className="flex h-9 shrink-0 cursor-pointer items-center gap-2 border-t border-border px-4 text-[13px]">
      <Checkbox
        ref={buttonRef}
        checked={checked}
        onCheckedChange={(checked) => onChange(checked === true)}
        onKeyDown={(event) => {
          if (event.key === 'Tab' && event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            inputRef.current?.focus()
          } else if (event.key === 'Tab' || event.key === 'Escape') {
            event.stopPropagation()
            close()
            triggerRef.current?.focus()
          }
        }}
      />
      {t('startPage.followSidebarProjectOrder', 'Follow sidebar project order')}
    </label>
  )
}
