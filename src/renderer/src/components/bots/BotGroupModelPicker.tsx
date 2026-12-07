// Per-bot model selector for group chat rooms: shows the targeted bot's model or a group switcher.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { cn } from '@/lib/class-names'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  sessionOptionDispatchUnconfirmed,
  type SessionOptionDescriptor,
  type SessionOptionValue
} from '../../../../shared/native-chat/input/native-chat-session-options'
import {
  nativeChatSessionOptionActionLabel,
  nativeChatSessionOptionDisabledReason
} from '../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { BotAvatar } from './BotAvatar'
import { botErrorText } from './bot-presentation'
import {
  extraOptionsOf,
  modelDescriptorOf,
  summarizeBotGroupModelTrigger,
  writeBotGroupModelOverride,
  type BotGroupModelEntry,
  type BotGroupModelSession
} from './bot-group-model-picker-state'
import { useNativeChatPickerFocusReturn } from '../native-chat/composer/focus/native-chat-picker-focus-return'
import { NativeChatModelCombobox } from '../native-chat/session/options/controls/NativeChatModelCombobox'
import { NativeChatSessionOptionPickerTrigger } from '../native-chat/session/options/controls/NativeChatSessionOptionPickerTrigger'
import { NativeChatSessionOptionRows } from '../native-chat/session/options/controls/NativeChatSessionOptionRows'
import { NativeChatSessionOptionWriteGroup } from '../native-chat/session/options/controls/NativeChatSessionOptionWriteGroup'
import { runSessionOptionSurfaceCall } from '../native-chat/session/options/controls/native-chat-session-option-surface-call'
import { sayNativeChatSessionOptionTranslated as say } from '../native-chat/session/options/controls/native-chat-session-option-labels-text'

export type { BotGroupModelEntry, BotGroupModelSession }

type BotGroupModelPickerProps = {
  group: BotGroup
  threadId: string | undefined
  recipientId: string | null
  entries: readonly BotGroupModelEntry[]
  onGroupChange: (group: BotGroup) => void
  focusComposer?: () => void
  /** Overrides RPC write in tests/fixtures. */
  onSetModelOverride?: (botId: string, model: string | null) => Promise<void>
  /** Fixtures only: open the popover on initial mount. */
  defaultOpen?: boolean
}

export const BotGroupModelPicker = memo(function BotGroupModelPicker({
  group,
  threadId,
  recipientId,
  entries,
  onGroupChange,
  focusComposer,
  onSetModelOverride,
  defaultOpen
}: BotGroupModelPickerProps): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const [open, setOpen] = useState(Boolean(defaultOpen))
  const [selectedBotId, setSelectedBotId] = useState<string | null>(
    () => recipientId ?? entries[0]?.bot.id ?? null
  )
  const [savingBotId, setSavingBotId] = useState<string | null>(null)
  const [pendingOptionIds, setPendingOptionIds] = useState<ReadonlySet<string>>(() => new Set())
  const focusReturn = useNativeChatPickerFocusReturn(focusComposer)

  const recipientEntry = useMemo(
    () => (recipientId ? entries.find((entry) => entry.bot.id === recipientId) : undefined),
    [entries, recipientId]
  )
  const activeEntry = useMemo(
    () =>
      entries.find((entry) => entry.bot.id === selectedBotId) ??
      recipientEntry ??
      entries[0] ??
      undefined,
    [entries, selectedBotId, recipientEntry]
  )

  const demandedRef = useRef<string | null>(null)
  const activeSession = activeEntry?.session
  const activeBotId = activeEntry?.bot.id ?? null
  useEffect(() => {
    if (!open || !activeBotId) {
      demandedRef.current = null
      return
    }
    const key = `${activeBotId}:${activeEntry?.member.sessionId ?? ''}`
    if (demandedRef.current !== key) {
      demandedRef.current = key
      activeSession?.optionSurface.demandModelCatalog?.()
    }
  }, [open, activeBotId, activeEntry?.member.sessionId, activeSession])

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setSelectedBotId(recipientEntry?.bot.id ?? entries[0]?.bot.id ?? null)
      }
      setOpen(next)
    },
    [entries, recipientEntry]
  )

  const writeModel = useCallback(
    async (entry: BotGroupModelEntry, model: string | null) => {
      if (savingBotId !== null) {
        return
      }
      focusReturn.notePick()
      setSavingBotId(entry.bot.id)
      try {
        await (onSetModelOverride
          ? onSetModelOverride(entry.bot.id, model)
          : writeBotGroupModelOverride({ group, threadId, entry, model, onGroupChange }))
      } catch (error) {
        toast.error(botErrorText(error))
      } finally {
        setSavingBotId(null)
      }
    },
    [focusReturn, group, onGroupChange, onSetModelOverride, savingBotId, threadId]
  )

  const markPending = useCallback(
    (id: string) => (pick: unknown) =>
      setPendingOptionIds((current) => {
        const next = new Set(current)
        if (pick === null) {
          next.delete(id)
        } else {
          next.add(id)
        }
        return next
      }),
    []
  )

  const handleSetExtraOption = useCallback(
    (entry: BotGroupModelEntry, descriptor: SessionOptionDescriptor, value: SessionOptionValue) => {
      const surface = entry.session?.optionSurface
      if (!surface || pendingOptionIds.has(descriptor.id)) {
        return
      }
      focusReturn.notePick()
      runSessionOptionSurfaceCall({ id: descriptor.id, value }, markPending(descriptor.id), () =>
        surface.setOption(descriptor.id, value)
      )
    },
    [focusReturn, markPending, pendingOptionIds]
  )

  const handleAction = useCallback(
    (entry: BotGroupModelEntry, descriptor: SessionOptionDescriptor) => {
      const surface = entry.session?.optionSurface
      if (!surface || pendingOptionIds.has(descriptor.id)) {
        return
      }
      if (descriptor.action?.type !== 'agent-picker') {
        focusReturn.notePick()
      }
      setOpen(false)
      runSessionOptionSurfaceCall({ id: descriptor.id }, markPending(descriptor.id), () =>
        surface.invokeAction(descriptor.id)
      )
    },
    [focusReturn, markPending, pendingOptionIds]
  )

  if (entries.length === 0 || !activeEntry) {
    return null
  }

  const recipientModel = modelDescriptorOf(recipientEntry)
  const recipientOptions = extraOptionsOf(recipientEntry)
  const trigger = summarizeBotGroupModelTrigger(entries, recipientEntry, {
    modelWord: t('components.native-chat.composer.model', 'Model'),
    modelsWord: t('bots.groups.models.trigger', 'Models'),
    defaultShort: t('bots.groups.models.defaultShort', 'Default'),
    overrideCount: (count) => t('bots.groups.models.overrideCount', '{{count}} custom', { count }),
    triggerBot: (name, model) =>
      t('bots.groups.models.triggerBot', '{{name}} model: {{model}}', { name, model }),
    triggerAccessible: t('bots.groups.models.triggerAccessible', 'Models for bots in this group')
  })

  const activeModel = modelDescriptorOf(activeEntry)
  const activeOptions = extraOptionsOf(activeEntry)
  const activeBusy = savingBotId === activeEntry.bot.id
  const activeModelReason = activeModel
    ? nativeChatSessionOptionDisabledReason(activeModel.disabledReason, say)
    : null
  const activeCurrentValue =
    activeModel?.kind.type === 'select'
      ? (activeModel.fallbackModel ?? activeModel.kind.currentValue)
      : (activeEntry.member.model ?? activeEntry.bot.launch?.model ?? '')
  const sourceLabel = activeEntry.bot.launch?.model
    ? t('bots.groups.models.sourceBot', 'Bot default')
    : t('bots.groups.models.sourceInherited', 'Inherited default')
  const dispatched = Boolean(
    recipientModel &&
    (sessionOptionDispatchUnconfirmed(recipientModel) ||
      recipientOptions.some(sessionOptionDispatchUnconfirmed))
  )

  return (
    <div className="flex min-w-0 items-center text-chat-foreground-faint">
      <Popover open={open} onOpenChange={handleOpenChange}>
        <NativeChatSessionOptionPickerTrigger
          modelLabel={trigger.modelLabel}
          optionsLabel={trigger.optionsLabel}
          tooltipLabel={trigger.tooltipLabel}
          accessibleName={trigger.accessibleName}
          disabled={false}
          disabledReason={null}
          dispatched={dispatched}
          triggerRef={focusReturn.triggerRef}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              handleOpenChange(true)
            }
          }}
        />
        <PopoverContent
          align="end"
          side="top"
          collisionPadding={8}
          className="flex w-96 max-w-(--radix-popover-content-available-width) flex-col"
          onOpenAutoFocus={(event) => {
            const content = event.currentTarget
            if (!(content instanceof HTMLElement)) {
              return
            }
            const search = content.querySelector<HTMLElement>('[cmdk-input]')
            if (search) {
              event.preventDefault()
              search.focus({ preventScroll: true })
            }
          }}
          onInteractOutside={focusReturn.onInteractOutside}
          onCloseAutoFocus={focusReturn.onCloseAutoFocus}
          onKeyDown={(event) => {
            if (
              event.key === 'Escape' &&
              !(event.target instanceof HTMLInputElement) &&
              event.target instanceof Node &&
              event.currentTarget.contains(event.target)
            ) {
              setOpen(false)
            }
          }}
        >
          {entries.length > 1 ? (
            <div
              role="tablist"
              aria-label={t('bots.groups.models.selectBot', 'Select bot')}
              className="scrollbar-sleek flex max-h-24 flex-wrap gap-1 overflow-y-auto border-b border-border p-1.5"
            >
              {entries.map((entry) => {
                const selected = entry.bot.id === activeEntry.bot.id
                return (
                  <button
                    key={entry.bot.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    data-current={selected ? 'true' : undefined}
                    className={cn(
                      'inline-flex max-w-40 items-center gap-1.5 rounded-md px-2 py-1 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                      selected
                        ? 'bg-accent font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                    )}
                    onClick={() => setSelectedBotId(entry.bot.id)}
                  >
                    <BotAvatar bot={entry.bot} className="size-4 shrink-0" />
                    <span className="truncate">{entry.bot.name}</span>
                    {entry.member.model ? (
                      <span
                        aria-label={t('bots.groups.models.customOverrideDot', 'Custom model')}
                        className="size-1.5 shrink-0 rounded-full bg-foreground/60"
                      />
                    ) : null}
                  </button>
                )
              })}
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2 border-b border-border px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <BotAvatar bot={activeEntry.bot} className="size-4 shrink-0" />
              <span className="truncate text-xs font-medium text-foreground">
                {activeEntry.bot.name}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {structuredAgentLabel(activeEntry.bot.agent)}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {activeEntry.member.model ? (
                <Button
                  type="button"
                  variant="link"
                  size="inlineText"
                  disabled={activeBusy}
                  onClick={() => void writeModel(activeEntry, null)}
                >
                  {t('bots.groups.models.resetToDefault', 'Reset to default')}
                </Button>
              ) : (
                <span className="text-2xs text-muted-foreground">{sourceLabel}</span>
              )}
            </div>
          </div>
          {activeModel && activeModel.kind.type === 'select' && !activeModel.action ? (
            <NativeChatModelCombobox
              choices={activeModel.kind.choices}
              currentValue={activeCurrentValue}
              readOnly={!activeModel.settable}
              readOnlyReason={activeModelReason}
              busy={activeBusy}
              onSelect={(value) => {
                if (value !== activeEntry.member.model || activeModel.valueSource !== 'applied') {
                  void writeModel(activeEntry, value)
                }
              }}
              cliUpdate={activeEntry.session?.optionSurface.cliUpdate}
            />
          ) : activeModel?.action ? (
            <NativeChatSessionOptionWriteGroup busy={activeBusy} className="flex flex-col p-1">
              {activeModelReason && !activeModel.settable ? (
                <div className="px-2 py-1 text-xs text-muted-foreground">{activeModelReason}</div>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={!activeModel.settable}
                className="w-full justify-start"
                onClick={() => handleAction(activeEntry, activeModel)}
              >
                {nativeChatSessionOptionActionLabel(activeModel, say)}
              </Button>
            </NativeChatSessionOptionWriteGroup>
          ) : (
            <div className="px-3 py-2 text-xs text-muted-foreground">
              {t('bots.groups.models.unavailable', 'Model options are not available yet.')}
            </div>
          )}
          {activeOptions.length > 0 ? (
            <NativeChatSessionOptionRows
              options={activeOptions}
              shownReason={activeModel?.settable === false ? activeModelReason : null}
              pendingIds={pendingOptionIds}
              onSet={(descriptor, value) => handleSetExtraOption(activeEntry, descriptor, value)}
              onAction={(descriptor) => handleAction(activeEntry, descriptor)}
            />
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  )
})
