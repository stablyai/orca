import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { BotModelRelay, RelaySlot } from '#shared/bots/bot-model-relay'
import { useBotSettingsModel } from '@/components/settings/bots/use-bot-settings-model'
import { botErrorMessage } from '../core/bot-presentation'
import { BotModelRelayConfirm } from './BotModelRelayConfirm'
import { BotModelRelayOutcome } from './BotModelRelayOutcome'
import { BotModelRelayPicker, type RelayPickerResult } from './bot-model-relay-picker'
import { BotModelRelayRows } from './BotModelRelayRows'
import {
  commitRelayPickerResult,
  deriveRelaySectionView,
  runWithPending
} from './bot-model-relay-section-state'
import { useBotModelRelay } from './use-bot-model-relay'
import { useRelayModelLabels } from './use-relay-model-labels'
import {
  relaySlotViews,
  relayUsedBy,
  type ConfirmState,
  type SlotView
} from './bot-model-relay-view'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

function RelayLoadingSkeleton(): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      aria-label={t('bots.modelRelay.title', 'Model relay')}
      className="flex flex-col gap-1.5 px-0.5"
    >
      <div className="flex h-7 items-center justify-between px-1">
        <span className="h-3.5 w-20 animate-pulse rounded bg-muted" />
        <span className="h-4 w-8 animate-pulse rounded-full bg-muted" />
      </div>
      {[1, 2, 3].map((row) => (
        <div key={row} className="flex h-8 items-center gap-2 px-1">
          <span className="h-3.5 w-14 animate-pulse rounded bg-muted" />
          <span className="h-3.5 w-28 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </section>
  )
}

function RelayLoadFailed({ onRetry }: { onRetry: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <section className="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
      <span>{t('bots.modelRelay.loadFailed', "Couldn't load model relay.")}</span>
      <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
        {t('bots.modelRelay.retryLoad', 'Retry')}
      </Button>
    </section>
  )
}

export function BotModelRelaySection({
  bot,
  readOnly,
  offline
}: {
  bot: Bot
  readOnly: boolean
  offline: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const now = useNow(30_000)
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  const inheritedPrimary = useBotSettingsModel(bot, worktreeId)
  const { supported, view, loading, error, saving, refresh, setRelay, switchSlot, setPrimary } =
    useBotModelRelay(bot)
  const [pickerSlot, setPickerSlot] = useState<RelaySlot | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [actionPending, setActionPending] = useState(false)

  const config = view ? view.config : (bot.modelRelay ?? null)
  const state = view?.state ?? null
  const override = state?.override
  const slotViews = useMemo<SlotView[]>(() => relaySlotViews(bot, config), [bot, config])
  const usedBy = useMemo(() => relayUsedBy(slotViews), [slotViews])
  const needsRelayLabels = supported && (Boolean(config?.backups.length) || Boolean(override))
  const modelLabels = useRelayModelLabels(bot, slotViews, needsRelayLabels, override?.agent)

  if (!supported) {
    return null
  }
  if (loading && !view) {
    return <RelayLoadingSkeleton />
  }
  if (error && !view) {
    return <RelayLoadFailed onRetry={() => void refresh()} />
  }

  const derived = deriveRelaySectionView({
    t,
    bot,
    config,
    state,
    slotViews,
    modelLabels,
    inheritedLabel: inheritedPrimary?.model?.label,
    pickerSlot,
    confirm,
    now
  })
  const disabled = readOnly || offline || saving || actionPending

  const openPicker = (slot: RelaySlot): void => {
    if (!disabled) {
      setConfirm(null)
      setPickerSlot(slot)
    }
  }

  const applyPicker = (result: RelayPickerResult): Promise<void> =>
    pickerSlot === null
      ? Promise.resolve()
      : commitRelayPickerResult({
          slot: pickerSlot,
          result,
          config,
          slotViews,
          invalidMsg: t('bots.modelRelay.invalidChoice', 'Choose a valid model and effort.'),
          setPrimary,
          setRelay,
          onDone: () => setPickerSlot(null)
        })

  const toggleAuto = async (nextEnabled: boolean): Promise<void> => {
    if (disabled) {
      return
    }
    const backups = config?.backups ?? []
    const next: BotModelRelay | null =
      nextEnabled || backups.length > 0 ? { enabled: nextEnabled, backups } : null
    try {
      await setRelay(next)
    } catch (cause) {
      toast.error(botErrorMessage(cause))
    }
  }

  const confirmChoice = async (): Promise<void> => {
    if (!confirm) {
      return
    }
    const slot = confirm.slot
    await runWithPending(
      setActionPending,
      async () => {
        await switchSlot(slot)
        setConfirm(null)
      },
      (cause) => toast.error(botErrorMessage(cause))
    )
  }

  const resolveManualSwitch = (slot: RelaySlot): void => {
    if (!disabled) {
      setConfirm({
        slot,
        kind: derived.halted ? 'retry' : 'switch',
        done: !derived.halted && derived.activeSlot > 1 && derived.taskDone
      })
    }
  }

  return (
    <section
      aria-label={t('bots.modelRelay.title', 'Model relay')}
      data-model-relay=""
      className="flex flex-col gap-1.5 px-0.5"
    >
      <div className="flex h-7 items-center justify-between gap-2 px-1">
        <h3 className="text-xs font-semibold text-muted-foreground/80">
          {t('bots.modelRelay.title', 'Model relay')}
        </h3>
        <div className="flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">
            {t('bots.modelRelay.autoRelay', 'Automatic relay')}
          </span>
          <Switch
            size="compact"
            checked={derived.enabled}
            disabled={disabled || readOnly || offline}
            aria-label={t('bots.modelRelay.autoRelay', 'Automatic relay')}
            onCheckedChange={(checked) => void toggleAuto(checked)}
          />
        </div>
      </div>
      <BotModelRelayRows
        slots={slotViews}
        activeSlot={override ? null : derived.activeSlot}
        manual={!derived.enabled}
        halted={derived.halted}
        failures={derived.failuresOfSlot}
        cooldowns={derived.cooldowns}
        now={now}
        inheritedLabel={inheritedPrimary?.model?.label}
        modelLabels={modelLabels}
        disabled={disabled}
        readOnly={readOnly}
        offline={offline}
        saving={saving}
        pickerSlot={pickerSlot}
        confirmation={
          confirm && {
            slot: confirm.slot,
            content: (
              <BotModelRelayConfirm
                confirm={confirm}
                model={derived.confirmModel}
                halted={derived.halted !== undefined}
                disabled={saving || actionPending}
                onCancel={() => setConfirm(null)}
                onConfirm={() => void confirmChoice()}
              />
            )
          }
        }
        onOpen={openPicker}
        onSwitch={resolveManualSwitch}
      />
      <BotModelRelayOutcome
        halted={derived.halted !== undefined}
        status={derived.status}
        saving={saving}
        actionPending={actionPending}
        readOnly={readOnly}
        offline={offline}
        onRetry={() => resolveManualSwitch(1)}
      />
      {pickerSlot !== null ? (
        <BotModelRelayPicker
          bot={bot}
          slot={pickerSlot}
          open={pickerSlot !== null}
          current={derived.pickerCurrent}
          usedBy={usedBy}
          canClear={derived.pickerCanClear}
          saving={saving}
          onClose={() => setPickerSlot(null)}
          onConfirm={(result) => void applyPicker(result)}
        />
      ) : null}
    </section>
  )
}
