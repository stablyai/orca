// Region and group-mode pickers inside the Feishu/Lark setup dialog.
import React from 'react'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  LARK_GROUP_MODES,
  type LarkGroupMode,
  type LarkRegion
} from '../../../../../shared/connector-bot-lark-contract'

export function RegionPicker(p: {
  region: LarkRegion
  onPick: (r: LarkRegion) => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <RadioGroup
      value={p.region}
      disabled={p.disabled}
      onValueChange={(value) => {
        if (value === 'feishu' || value === 'lark') {
          p.onPick(value)
        }
      }}
      aria-label={t('bots.lark.setup.step1Title', 'Choose Feishu or Lark')}
    >
      {(['feishu', 'lark'] as const).map((id) => {
        const on = p.region === id
        return (
          <RadioGroupItemSlot key={id} value={id}>
            <button
              type="button"
              disabled={p.disabled}
              className={cn(
                'flex min-h-10 w-full items-center gap-2.5 rounded-lg border px-3 py-[9px] text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                on ? 'border-primary bg-accent/40' : 'border-border bg-background hover:bg-muted/40'
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'size-3.5 shrink-0 rounded-full border',
                  on ? 'border-[4px] border-primary' : 'border-muted-foreground/60'
                )}
              />
              <span className="min-w-0 truncate font-medium leading-tight">
                {id === 'feishu'
                  ? t('bots.lark.region.feishu', 'Feishu (中国大陆)')
                  : t('bots.lark.region.lark', 'Lark')}
              </span>
            </button>
          </RadioGroupItemSlot>
        )
      })}
    </RadioGroup>
  )
}

export function GroupModePicker(p: {
  groupMode: LarkGroupMode
  onPick: (m: LarkGroupMode) => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const copy: Record<LarkGroupMode, { label: string; detail: string }> = {
    mention_only: {
      label: t('bots.lark.setup.groupMentionOnly', 'Only when mentioned'),
      detail: t(
        'bots.lark.setup.groupMentionOnlyDetail',
        'No group-read permission and no admin approval. Without it the platform only sends @mentions, so a thread follow-up needs another @mention.'
      )
    },
    all_group_messages: {
      label: t('bots.lark.setup.groupAll', 'Every group message'),
      detail: t(
        'bots.lark.setup.groupAllDetail',
        'Adds group-read access so thread follow-ups work without another @mention. An admin may have to approve it.'
      )
    }
  }
  return (
    <RadioGroup
      value={p.groupMode}
      disabled={p.disabled}
      onValueChange={(value) => {
        if (value === 'mention_only' || value === 'all_group_messages') {
          p.onPick(value)
        }
      }}
      aria-label={t('bots.lark.setup.groupHeading', 'Group messages')}
    >
      {LARK_GROUP_MODES.map((mode) => {
        const on = p.groupMode === mode
        return (
          <RadioGroupItemSlot key={mode} value={mode}>
            <button
              type="button"
              disabled={p.disabled}
              className={cn(
                'flex w-full items-start gap-2.5 rounded-lg border px-3 py-[9px] text-left text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                on ? 'border-primary bg-accent/40' : 'border-border bg-background hover:bg-muted/40'
              )}
            >
              <span
                aria-hidden
                className={cn(
                  'mt-1 size-3.5 shrink-0 rounded-full border',
                  on ? 'border-[4px] border-primary' : 'border-muted-foreground/60'
                )}
              />
              <span className="min-w-0">
                <span className="block font-medium leading-tight">{copy[mode].label}</span>
                <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">
                  {copy[mode].detail}
                </span>
              </span>
            </button>
          </RadioGroupItemSlot>
        )
      })}
    </RadioGroup>
  )
}
