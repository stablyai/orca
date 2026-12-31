import { useMemo } from 'react'
import { ArrowLeft, ChevronDown, Lock, Maximize2, PanelRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import {
  normalizeSubagentState,
  subagentWorkStartedAt
} from '#shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import {
  subagentEntryRunsOn,
  subagentRoleLabel
} from '#shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import type { NativeChatSubagentEntry } from '#shared/native-chat/native-chat-types'
import type { NativeChatSubagentRow } from '#shared/native-chat/transcript/native-chat-transcript-projection'
import { sayNativeChatSessionOptionTranslated as sayOption } from '../session/options/controls/native-chat-session-option-labels-text'
import { SubagentElapsed } from './NativeChatSubagentRun'
import { NativeChatSubagentStatusIcon } from './NativeChatSubagentStatusIcon'
import {
  sayNativeChatSubagentGroupWith,
  sayNativeChatSubagentStateHeading
} from './native-chat-subagent-group-words-text'
import { nativeChatSubagentSwitcherItems } from './native-chat-subagent-switcher-items'
import {
  NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE,
  NATIVE_CHAT_SUBAGENT_SHEET_CLOSE_ATTRIBUTE,
  type NativeChatSubagentSheetControls
} from '@/lib/agent-session/navigation/native-chat-open-subagent'

const MAIN = ''

function SubagentPresentationToggleButton({
  controls
}: {
  controls: NativeChatSubagentSheetControls
}): React.JSX.Element | null {
  const t = useTranslate()
  const { presentation, canShowBeside, onTogglePresentation } = controls
  if (!presentation || !onTogglePresentation) {
    return null
  }
  const isBeside = presentation === 'beside'
  const disabled = !isBeside && !canShowBeside
  const label = isBeside
    ? t('components.native-chat.subagents.viewAsSheet', 'View as sheet')
    : t('components.native-chat.subagents.openBesideChat', 'Open beside chat')
  const tooltip = disabled
    ? t('components.native-chat.subagents.openBesideChatNarrow', 'Widen chat to open beside')
    : label
  const button = (
    <Button
      type="button"
      variant="ghost-muted"
      size="icon-xs"
      className="shrink-0"
      aria-label={label}
      disabled={disabled}
      onClick={onTogglePresentation}
    >
      {isBeside ? (
        <Maximize2 aria-hidden className="size-4" />
      ) : (
        <PanelRight aria-hidden className="size-4" />
      )}
    </Button>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {disabled ? <span className="inline-flex">{button}</span> : button}
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

/** Tops a subagent's view in one line: back, a switcher over every subagent, its clock, Stop, layout toggle and Close. */
export function NativeChatSubagentSheetHeader({
  chain,
  entries,
  subagentRows,
  onOpen,
  controls
}: {
  /** The spawn chain down to the open subagent, outermost first. */
  chain: readonly string[]
  /** Every subagent the session names, in roster order. */
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  subagentRows: ReadonlyMap<string, readonly NativeChatSubagentRow[]>
  onOpen: (agentId: string | null) => void
  controls: NativeChatSubagentSheetControls
}): React.JSX.Element {
  const t = useTranslate()
  const unnamed = t('components.native-chat.subagents.unnamed', 'Subagent')
  const mainAgent = t('components.native-chat.subagents.mainAgent', 'Main agent')
  const items = useMemo(
    () => nativeChatSubagentSwitcherItems(entries, subagentRows, unnamed),
    [entries, subagentRows, unnamed]
  )
  const labelOf = (id: string): string => items.find((item) => item.id === id)?.label ?? unnamed
  const agentId = chain.at(-1)!
  const parentId = chain.at(-2)
  const back =
    parentId !== undefined
      ? { label: labelOf(parentId), to: parentId }
      : controls.run
        ? { label: controls.run, to: null }
        : { label: mainAgent, to: null }
  const entry = entries.get(agentId)
  const state = entry ? normalizeSubagentState(entry.state) : null
  const counting = state === 'working'
  const backLabel = t('components.native-chat.subagents.backTo', 'Back to {{value0}}', {
    value0: back.label
  })
  const showBack = controls.presentation !== 'beside' || parentId !== undefined
  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-border/60 px-2 text-chat-foreground-strong">
      {showBack ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={backLabel}
              onClick={() => onOpen(back.to)}
            >
              <ArrowLeft aria-hidden className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {backLabel}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {state ? <NativeChatSubagentStatusIcon state={state} still /> : null}
      <div className="flex min-w-10 flex-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="inlineChip" className="min-w-0 shrink">
              <span id={controls.titleId} className="min-w-0 truncate text-sm font-medium">
                {labelOf(agentId)}
              </span>
              <ChevronDown aria-hidden className="text-chat-foreground-faint" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-80">
            <DropdownMenuRadioGroup
              value={agentId}
              onValueChange={(value) => onOpen(value === MAIN ? null : value)}
            >
              <DropdownMenuRadioItem value={MAIN}>{mainAgent}</DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {items.map((item) => {
                const listed = entries.get(item.id)
                const listedState = listed ? normalizeSubagentState(listed.state) : null
                return (
                  <DropdownMenuRadioItem
                    key={item.id}
                    value={item.id}
                    aria-current={item.id === agentId ? 'true' : undefined}
                    // Children sit under the subagent that spawned them.
                    style={{ paddingInlineStart: `${2 + item.depth * 0.875}rem` }}
                  >
                    <span className="flex size-3 shrink-0 items-center justify-center">
                      {listedState ? (
                        <NativeChatSubagentStatusIcon state={listedState} still />
                      ) : null}
                    </span>
                    {/* Wraps rather than ellipsizing, so a label's own period never runs into one. */}
                    <span className="line-clamp-2 min-w-0 flex-1 break-words">{item.label}</span>
                    {listedState ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {sayNativeChatSubagentStateHeading(listedState)}
                      </span>
                    ) : null}
                  </DropdownMenuRadioItem>
                )
              })}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="mr-1 flex min-w-0 items-center text-xs whitespace-nowrap text-chat-foreground-faint tabular-nums">
        {/* While it works its live line already says so; only the clock shows here. */}
        <span
          aria-live="polite"
          className={
            counting ? 'sr-only' : cn('min-w-0 truncate', state === 'failed' && 'text-destructive')
          }
        >
          {state ? sayNativeChatSubagentStateHeading(state) : null}
        </span>
        {entry?.startedAt !== undefined ? (
          // Ticking digits stay out of live announcements.
          <span
            aria-hidden={counting || undefined}
            // A state's word needs the room more than its clock does.
            className={cn(
              'shrink-0',
              counting ? '@max-[20rem]/subagent-sheet:hidden' : '@max-[24rem]/subagent-sheet:hidden'
            )}
          >
            {counting ? null : <span className="whitespace-pre">{' · '}</span>}
            <SubagentElapsed
              startedAt={subagentWorkStartedAt(entry) ?? entry.startedAt}
              settledAt={entry.settledAt ?? null}
              counting={counting}
            />
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        {controls.stop}
        <SubagentPresentationToggleButton controls={controls} />
        <Button
          {...{ [NATIVE_CHAT_SUBAGENT_SHEET_CLOSE_ATTRIBUTE]: '' }}
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          className="shrink-0"
          aria-label={t('components.native-chat.subagents.close', 'Close')}
          onClick={() => onOpen(null)}
        >
          <X aria-hidden className="size-4" />
        </Button>
      </div>
    </div>
  )
}

/** Stands where the composer would: a subagent takes no messages, so it says what ran and on what. */
export function NativeChatSubagentReadOnlyBar({
  entry
}: {
  entry: NativeChatSubagentEntry | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const runsOn = entry ? subagentEntryRunsOn(entry, sayOption) : null
  const role = subagentRoleLabel(entry?.agentType, t)
  const facts = [
    runsOn,
    role,
    typeof entry?.tokens === 'number'
      ? sayNativeChatSubagentGroupWith(t)('tokens', {
          value0: formatContextTokenCount(entry.tokens)
        })
      : null
  ].filter((fact) => fact !== null && fact !== undefined && fact !== '')
  return (
    // The rows' gutter, so the bar's edges meet the transcript's. A short pane keeps room for its rows.
    <div className="scrollbar-sleek max-h-1/3 shrink-0 overflow-y-auto px-4 pt-2 pb-4 [scrollbar-gutter:stable_both-edges]">
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-[5px]">
        <div className="flex items-center gap-3 rounded-xl border border-chat-composer-border bg-muted px-3.5 py-2 text-xs text-muted-foreground">
          <Lock aria-hidden className="size-4 shrink-0 text-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-foreground">
              {t('components.native-chat.subagents.readOnly', 'Read-only')}
            </span>
            <span className="block">
              {t('components.native-chat.subagents.readOnlyReason', 'You can’t message a subagent')}
            </span>
          </span>
          {facts.length > 0 ? (
            <span className="min-w-0 max-w-1/2 truncate tabular-nums @max-[30rem]/subagent-sheet:hidden">
              {facts.join(' · ')}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/** A Retry that worked goes away; the sheet takes its focus, so Esc and Tab still reach it. */
function handFocusToSheet(button: HTMLButtonElement): () => void {
  const sheet = button.closest<HTMLElement>(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`)
  return () => {
    if (document.activeElement === button) {
      sheet?.focus({ preventScroll: true })
    }
  }
}

/** Above the read-only bar when a finished subagent's own rows could not be read. */
export function NativeChatSubagentUnreadLine({
  onRetry
}: {
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="scrollbar-sleek shrink-0 overflow-y-auto px-4 pt-2 [scrollbar-gutter:stable_both-edges]">
      <div
        role="status"
        className="mx-auto flex w-full max-w-(--chat-content-max-width) items-center gap-2 px-[5px] text-xs text-chat-foreground-faint"
      >
        <span>
          {t('components.native-chat.subagents.stepsUnread', 'Its steps couldn’t be read')}
        </span>
        <Button ref={handFocusToSheet} type="button" variant="ghost" size="xs" onClick={onRetry}>
          {t('common.retry', 'Retry')}
        </Button>
      </div>
    </div>
  )
}

/** Pinned atop a sheet's rows while another agent's prompt waits: who, and the way to it. */
export function NativeChatSubagentNeedsYouLine({
  label,
  onShow
}: {
  /** The waiting subagent's name; null for the main agent. */
  label: string | null
  onShow: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    // Pins 8px under the header, painting over the rows that scroll beneath it.
    <div className="sticky -top-2 z-10 -mt-4 bg-chat-canvas pt-4 pb-1">
      <div
        role="status"
        className="flex items-center gap-2 rounded-[10px] border border-status-warning py-1.5 pr-1.5 pl-3 text-xs text-chat-foreground-strong"
      >
        <span className="min-w-0 flex-1 truncate">
          {label === null
            ? t('components.native-chat.subagents.mainNeedsYou', 'Main agent needs you')
            : t('components.native-chat.subagents.agentNeedsYou', '{{name}} needs you', {
                name: label
              })}
        </span>
        <Button type="button" variant="outline" size="xs" onClick={onShow}>
          {t('components.native-chat.subagents.show', 'Show')}
        </Button>
      </div>
    </div>
  )
}
