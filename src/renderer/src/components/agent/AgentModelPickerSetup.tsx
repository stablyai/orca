import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { MENU_SURFACE_CLASS } from '@/components/ui/menu-surface'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { chatUnavailableLabel, entrySetupLabel } from './launch-menu/agent-menu-row-presentation'
import { agentPickBlocked } from './AgentLaunchOpenIn'
import { AgentPickerCatalogStatus } from './AgentPickerCatalogStatus'
import { terminalIgnoresModel } from './agent-model-start-detail'
import { optionEdit } from './AgentLaunchSetupFooter'
import { useAgentLaunchSetupState, useDemandSetupModelEfforts } from './agent-launch-setup-state'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import { NativeChatSessionSpeedButton } from '../native-chat/session/options/controls/NativeChatSessionSpeedButton'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'
import {
  displayedEffortLevel,
  effortLevelUnderUltracode,
  effortSliderLevels,
  ULTRACODE_EFFORT
} from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import {
  isReadOnlySessionOptionValue,
  type SessionOptionDescriptor,
  type SessionOptionSelectChoice,
  type SessionOptionValue
} from '#shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import {
  loneFastTier,
  speedButtonTiers
} from '#shared/native-chat/input/session-options/native-chat-session-speed-tiers'
import type { AgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import type {
  AgentPickerDraft,
  AgentPickerDraftOwner,
  AgentPickerEntry,
  AgentPickerSurface
} from '#shared/agent-launch/picker/agent-launch-picker'

const NOT_PENDING: ReadonlySet<string> = new Set()

const SETUP_ENTER_KEEP_SELECTOR =
  'input, textarea, button:not([role="switch"]), [aria-haspopup="menu"], [role^="menuitem"]'

/** Enter closes the picker from setup controls (sliders, switches, panel), except nested menus/inputs. */
export function handleModelPickerSetupEnter(event: KeyboardEvent, onDone: () => void): void {
  if (event.key !== 'Enter' || isImeOwnedKeyboardEvent(event)) {
    return
  }
  if (event.target instanceof Element && event.target.closest(SETUP_ENTER_KEEP_SELECTOR)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  onDone()
}

const previousEffort = new WeakMap<AgentPickerDraftOwner, { scope: string; value?: string }>()

function Reasoning({
  draftScope,
  scope,
  descriptor,
  modelDefault,
  onSet
}: {
  draftScope: AgentPickerDraftOwner
  scope: string
  descriptor: SessionOptionDescriptor
  /** The level the model runs at when none is chosen. */
  modelDefault: string | undefined
  onSet: (value: string) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const saved = previousEffort.get(draftScope)
  if (descriptor.kind.type !== 'select') {
    return null
  }
  const { choices, currentValue } = descriptor.kind
  const { stops: levels, ultracode } = effortSliderLevels(choices)
  const active = currentValue ?? modelDefault
  const ultracodeOn = active === ULTRACODE_EFFORT
  const remembered = saved?.scope === scope ? saved.value : undefined
  const underlying = effortLevelUnderUltracode(levels, remembered)
  const value = displayedEffortLevel(levels, active)
  const disabled = !descriptor.settable || isReadOnlySessionOptionValue(descriptor)
  // Arguments can own the level, which is then named rather than offered.
  const current =
    choices.find((choice) => choice.value === value) ?? (levels.length ? null : choices[0])
  const label = t('agentPicker.reasoning', 'Reasoning')
  const index = levels.findIndex((level) => level.value === value)
  const levelName = (level: SessionOptionSelectChoice): string =>
    nativeChatSessionChoiceLabel(level, say, descriptor.id)
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 pt-0.5 text-xs">
        <span className="font-medium">{label}</span>
        <span className="truncate text-muted-foreground">
          {current ? levelName(current) : t('agentPicker.effortDefault', 'Default')}
        </span>
      </div>
      {levels.length > 1 ? (
        <Slider
          className="mt-2 mb-2.5 h-5 last:mb-0 [&_[data-slot=slider-track]]:h-3"
          // An unset level shouldn't look like the first stop.
          hideThumb={index === -1}
          thumbLabels={[label]}
          thumbValueLabels={current ? [levelName(current)] : undefined}
          min={0}
          max={levels.length - 1}
          stops={levels.length}
          // -1 while unset, so picking the first level is still a change.
          value={[index]}
          disabled={disabled}
          onValueChange={([next]) => {
            const level = levels[next ?? 0]
            if (level && level.value !== active) {
              onSet(level.value)
            }
          }}
        />
      ) : null}
      {ultracode ? (
        <SwitchRow
          label={levelName(ultracode)}
          checked={ultracodeOn}
          disabled={disabled || !underlying}
          onChange={(on) => {
            if (on) {
              previousEffort.set(draftScope, { scope, value: active })
              onSet(ultracode.value)
            } else if (underlying) {
              onSet(underlying)
            }
          }}
        />
      ) : null}
    </>
  )
}

function SwitchRow({
  label,
  checked,
  disabled,
  onChange
}: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <label className="flex min-h-6 cursor-pointer items-center justify-between gap-2 text-xs">
      {label}
      <Switch
        size="compact"
        className="h-3 w-5"
        thumbClassName="size-2 data-[state=checked]:translate-x-2"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </label>
  )
}

function Speed({
  descriptor,
  onSet
}: {
  descriptor: SessionOptionDescriptor
  onSet: (value: SessionOptionValue) => void
}): React.JSX.Element | null {
  const { kind, settable } = descriptor
  if (kind.type === 'boolean') {
    return (
      <SwitchRow
        label={say('fastMode')}
        checked={kind.currentValue === true}
        disabled={!settable}
        onChange={onSet}
      />
    )
  }
  const speeds = speedButtonTiers(descriptor)
  if (!speeds) {
    return null
  }
  const fast = loneFastTier(speeds.tiers)
  return fast ? (
    <SwitchRow
      label={say('fastMode')}
      checked={kind.currentValue === fast.value}
      disabled={!settable}
      onChange={(on) => onSet(on ? fast.value : speeds.standard.value)}
    />
  ) : (
    <div className="flex h-7 items-center justify-between gap-2 text-xs">
      {say('speed')}
      <NativeChatSessionSpeedButton
        label={say('speed')}
        standard={speeds.standard}
        tiers={speeds.tiers}
        current={
          kind.currentValue ??
          (descriptor.valueSource === 'default' && settable ? speeds.standard.value : undefined)
        }
        disabled={!settable}
        onSet={onSet}
      />
    </div>
  )
}

/** Why this agent can't chat here, or what its chat asks for first. */
function chatNote(entry: AgentPickerEntry, t: Translate): string | undefined {
  const refused = entry.rows.find((row) => row.kind === 'chat-unavailable')
  if (entry.surfaces.includes('chat')) {
    return entrySetupLabel(entry, t)
  }
  return refused?.kind === 'chat-unavailable' ? chatUnavailableLabel(refused.reason, t) : undefined
}

// Reading a model's levels can start its agent, so passing over a row must not.
const DWELL_MS = 300

function useDwelt(key: string, immediate: boolean): boolean {
  const [dwelt, setDwelt] = useState<string>()
  useEffect(() => {
    if (immediate) {
      return
    }
    const timer = setTimeout(() => setDwelt(key), DWELL_MS)
    return () => clearTimeout(timer)
  }, [key, immediate])
  return immediate || dwelt === key
}

/** What can be changed about how a model starts; empty when nothing can. */
export function AgentModelPickerSetup({
  draftScope,
  immediate,
  entry,
  draft,
  disabled,
  onEdit,
  onSurface,
  onDone
}: {
  draftScope: AgentPickerDraftOwner
  immediate: boolean
  entry: AgentPickerEntry
  draft: AgentPickerDraft
  disabled?: boolean
  onEdit: (edit: AgentPickerEdit) => void
  onSurface: (surface: AgentPickerSurface) => void
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const state = useAgentLaunchSetupState(entry, draft, disabled, 'unless-known')
  const { currentModel, models } = state
  const unavailable = !state.hasModels && entry.catalog.unavailable !== undefined
  const modelIgnored =
    draft.surface === 'terminal' &&
    terminalIgnoresModel(entry.agent) &&
    (state.hasModels || currentModel !== undefined)
  // Nothing to tune while the agent can't start, or where its terminal takes no such choice.
  const optionRows = unavailable || modelIgnored ? [] : state.optionRows
  const dwelt = useDwelt(`${entry.agent}\u0000${currentModel ?? ''}`, immediate)
  useDemandSetupModelEfforts(entry, dwelt ? currentModel : undefined)
  const model = models.find((candidate) => candidate.id === currentModel)
  const effort = optionRows.find(
    (row) => row.category === 'thought_level' && row.kind.type === 'select' && !row.action
  )
  const speed = optionRows.find(
    (row) =>
      (row.id === 'fastMode' && row.kind.type === 'boolean') || speedButtonTiers(row) !== null
  )
  const ultracode = optionRows.find((row) => row.id === 'ultracode')
  const others = optionRows.filter((row) => ![effort, ultracode, speed].includes(row))
  const set = (option: SessionOptionDescriptor, value: SessionOptionValue): void => {
    const edit = optionEdit(entry, option, value, currentModel)
    if (edit) {
      onEdit(edit)
    }
  }
  const note = chatNote(entry, t)
  const catalogMessage =
    !note && (unavailable || (!state.hasModels && entry.catalogRead === 'failed'))
      ? state.catalogMessage
      : null
  return (
    <div
      data-agent-model-setup=""
      className="flex shrink-0 flex-col px-2.5 py-2 empty:hidden"
      onKeyDownCapture={(event) => handleModelPickerSetupEnter(event, onDone)}
    >
      {effort ? (
        <Reasoning
          draftScope={draftScope}
          scope={JSON.stringify([entry.agent, currentModel, draft.surface])}
          descriptor={effort}
          modelDefault={model?.defaultEffort}
          onSet={(value) => set(effort, value)}
        />
      ) : null}
      {ultracode?.kind.type === 'boolean' ? (
        <SwitchRow
          label={say('ultracode')}
          checked={ultracode.kind.currentValue}
          disabled={!ultracode.settable}
          onChange={(on) => set(ultracode, on)}
        />
      ) : null}
      {speed ? <Speed descriptor={speed} onSet={(value) => set(speed, value)} /> : null}
      {others.length ? (
        <NativeChatSessionOptionRows
          options={others}
          shownReason={null}
          pendingIds={NOT_PENDING}
          divided={false}
          layout="menu"
          onSet={set}
          onAction={() => {}}
        />
      ) : null}
      {entry.surfaces.length > 1 ? (
        <SwitchRow
          label={t('agentPicker.openInTerminal', 'Open in terminal')}
          checked={draft.surface === 'terminal'}
          disabled={disabled || (draft.surface === 'terminal' && agentPickBlocked(entry, 'chat'))}
          onChange={(on) => onSurface(on ? 'terminal' : 'chat')}
        />
      ) : null}
      {modelIgnored ? (
        <p className="pt-1 text-xs leading-4 text-muted-foreground">
          {t(
            'agentPicker.terminalIgnoresModel',
            '{{agent}} uses its own model in the terminal. Your pick applies to chats.',
            { agent: entry.label }
          )}
        </p>
      ) : null}
      {catalogMessage ? (
        <div className="-mx-2.5">
          <AgentPickerCatalogStatus
            entry={entry}
            message={catalogMessage}
            retryable={state.catalogRetryable}
          />
        </div>
      ) : null}
      {note ? <p className="text-xs leading-4 text-muted-foreground">{note}</p> : null}
    </div>
  )
}

const CARD_ALIGN_OFFSET = -6
const CARD_VIEWPORT_PADDING = 8
const CARD_SLIDE_TRANSITION =
  'transform 120ms cubic-bezier(0.22, 1, 0.36, 1), opacity 90ms ease-out'
const CARD_FADE_TRANSITION = 'opacity 90ms ease-out'

/** Popper parks what it has yet to place at -200%. */
const unplaced = (element: HTMLElement): boolean =>
  Boolean(
    element
      .closest<HTMLElement>('[data-radix-popper-content-wrapper]')
      ?.style.transform.includes('-200%')
  )

/** False while the menu itself has no place yet: a card put beside it now would fly in from there. */
function syncSetupCardPosition(
  card: HTMLDivElement | null,
  root: HTMLDivElement | null,
  anchor: HTMLDivElement | null,
  wasVisible: RefObject<boolean>,
  animate: boolean
): boolean {
  const setupEl = card?.querySelector<HTMLElement>('[data-agent-model-setup]')
  if (!card || !root || !anchor || !setupEl || setupEl.childElementCount === 0) {
    wasVisible.current = false
    return true
  }
  const rootRect = root.getBoundingClientRect()
  const originTop = card.parentElement?.getBoundingClientRect().top ?? rootRect.top
  if (unplaced(root) || unplaced(card)) {
    wasVisible.current = false
    return false
  }
  const rowRect = anchor.getBoundingClientRect()
  const listRect = root.querySelector('[cmdk-list]')?.getBoundingClientRect()
  const rowTop = listRect
    ? Math.max(listRect.top, Math.min(rowRect.top, listRect.bottom - rowRect.height))
    : rowRect.top
  const cardHeight = card.offsetHeight
  const rawY = rowTop - originTop + CARD_ALIGN_OFFSET
  const minY = CARD_VIEWPORT_PADDING - originTop
  const maxY = Math.max(minY, window.innerHeight - CARD_VIEWPORT_PADDING - cardHeight - originTop)
  const y = Math.round(Math.max(minY, Math.min(rawY, maxY)))
  const shouldSlide =
    animate && wasVisible.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  card.style.transition = shouldSlide ? CARD_SLIDE_TRANSITION : CARD_FADE_TRANSITION
  card.style.transform = `translate3d(0, ${y}px, 0)`
  wasVisible.current = true
  return true
}

/** Places the setup beside the anchor row in a popover, or stacked under the list when narrow. */
export function AgentModelPickerSetupDock({
  beside,
  rootRef,
  anchorRef,
  anchorKey,
  label,
  hasQuery,
  onClose,
  children
}: {
  beside: boolean
  rootRef: RefObject<HTMLDivElement | null>
  anchorRef: RefObject<HTMLDivElement | null>
  anchorKey: string | undefined
  label: string | undefined
  hasQuery: boolean
  onClose: () => void
  children: ReactNode
}): React.JSX.Element | null {
  // Its popover mounts it a commit late, so placing it waits for the element itself.
  const [card, setCard] = useState<HTMLDivElement | null>(null)
  const wasVisible = useRef(false)
  useLayoutEffect(() => {
    if (!beside || !card) {
      wasVisible.current = false
      return
    }
    let frame = 0
    const place = (animate: boolean): void => {
      if (!syncSetupCardPosition(card, rootRef.current, anchorRef.current, wasVisible, animate)) {
        frame = requestAnimationFrame(() => place(false))
      }
    }
    place(true)
    return () => cancelAnimationFrame(frame)
  }, [beside, card, rootRef, anchorRef, anchorKey, children])
  useEffect(() => {
    if (!beside) {
      return
    }
    const list = rootRef.current?.querySelector('[cmdk-list]')
    if (!list) {
      return
    }
    const onScroll = (): void => {
      syncSetupCardPosition(card, rootRef.current, anchorRef.current, wasVisible, false)
    }
    list.addEventListener('scroll', onScroll, { passive: true })
    return () => list.removeEventListener('scroll', onScroll)
  }, [beside, card, rootRef, anchorRef])
  if (beside) {
    return (
      <Popover open>
        <PopoverAnchor virtualRef={rootRef} />
        <PopoverContent
          tone="bare"
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={8}
          className="z-[70] w-52"
          aria-label={label}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onKeyDownCapture={(event) => handleModelPickerSetupEnter(event, onClose)}
          // It is part of the menu, whose first Escape clears the search.
          onEscapeKeyDown={(event) => {
            event.preventDefault()
            if (!hasQuery) {
              onClose()
            }
          }}
        >
          <div
            ref={setCard}
            data-agent-model-setup-card=""
            className={cn(
              'pointer-events-auto w-52 overflow-hidden will-change-transform has-[[data-agent-model-setup]:empty]:pointer-events-none has-[[data-agent-model-setup]:empty]:opacity-0',
              MENU_SURFACE_CLASS,
              !children && 'pointer-events-none opacity-0'
            )}
          >
            {children}
          </div>
        </PopoverContent>
      </Popover>
    )
  }
  return children ? (
    <div className="shrink-0 border-t border-border has-[[data-agent-model-setup]:empty]:hidden">
      {children}
    </div>
  ) : null
}
