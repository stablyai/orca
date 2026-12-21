import { useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_GROUP_NAME_MAX_LENGTH } from '../../../../shared/bots/bot-group-pick'
import type { Bot } from '../../../../shared/bot-types'
import { BotAvatar } from './BotAvatar'
import { BotGroupFaceCluster } from './BotGroupFaceCluster'
import { BotGroupMemberRow } from './BotGroupMemberRow'
import { BotPickRows } from './BotPickList'
import { useBotPurposes } from './use-bot-purposes'
import {
  deleteBotGroupPreset,
  hasBotGroupPreset,
  isBotGroupPresetComplete,
  saveBotGroupPreset,
  updateBotGroupPreset,
  useBotGroupPresets,
  type BotGroupPreset
} from './bot-group-presets'

// Laid out like the sparse checkout presets in Settings: a row with Edit and Delete, and Edit
// swaps the row for an inline editor with Cancel and Save.
export function BotGroupPresetsDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  const presets = useBotGroupPresets()
  const [editId, setEditingId] = useState<string | null>(null)
  // Another window can delete the preset under the editor.
  const editingId = presets.some((preset) => preset.id === editId) ? editId : null
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        scrollable
        className="sm:max-w-md"
        onEscapeKeyDown={(event) => {
          if (editingId !== null) {
            event.preventDefault()
            setEditingId(null)
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('bots.groups.presets.manageTitle', 'Group presets')}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.groups.presets.manageDescription',
              'Start a preset from New group chat in the + menu. To add one, select New group…, type a name, and select Save as preset under the name.'
            )}
          </DialogDescription>
        </DialogHeader>
        {presets.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('bots.groups.presets.none', 'No presets yet.')}
          </p>
        ) : (
          <ul className="-my-1 divide-y divide-border">
            {presets.map((preset) => (
              <li key={preset.id} className="py-3">
                {editingId === preset.id ? (
                  <PresetEditor preset={preset} onDone={() => setEditingId(null)} />
                ) : (
                  <PresetRow
                    preset={preset}
                    busy={editingId !== null}
                    onEdit={() => setEditingId(preset.id)}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  )
}

const saveFailed = () =>
  toast.error(translate('bots.groups.presets.saveFailed', 'Could not save the preset.'))

function PresetRow({
  preset,
  busy,
  onEdit
}: {
  preset: BotGroupPreset
  busy: boolean
  onEdit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const members = preset.botKeys.flatMap((key) => bots.find((bot) => botRefKey(bot) === key) ?? [])
  const unavailable = preset.botKeys.length - members.length
  return (
    <div className="flex items-center gap-3">
      <PresetFaces members={members} unavailable={unavailable} />
      <div className="min-w-0 flex-1">
        <h4 className="truncate text-sm font-medium">{preset.name}</h4>
        <p className="text-xs text-muted-foreground">
          {preset.botKeys.length === 1
            ? t('bots.groups.presets.oneBot', '1 bot')
            : t('bots.groups.presets.bots', '{{count}} bots', { count: preset.botKeys.length })}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          aria-label={t('bots.groups.presets.edit', 'Edit {{name}}', { name: preset.name })}
          title={t('bots.groups.presets.edit', 'Edit {{name}}', { name: preset.name })}
          onClick={onEdit}
        >
          <Pencil className="size-3.5" />
        </Button>
        <Button
          variant="ghost-destructive"
          size="icon-sm"
          disabled={busy}
          aria-label={t('bots.groups.presets.delete', 'Delete {{name}}', { name: preset.name })}
          title={t('bots.groups.presets.delete', 'Delete {{name}}', { name: preset.name })}
          onClick={() => {
            if (!deleteBotGroupPreset(preset.id)) {
              saveFailed()
            }
          }}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

function PresetEditor({
  preset,
  onDone
}: {
  preset: BotGroupPreset
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const purposes = useBotPurposes()
  const [name, setName] = useState(preset.name)
  const [botKeys, setBotKeys] = useState(preset.botKeys)
  const manyHosts = new Set(bots.map((bot) => bot.hostId)).size > 1
  const unavailable = botKeys.filter((key) => !bots.some((bot) => botRefKey(bot) === key))
  const others = useBotGroupPresets().filter((other) => other.id !== preset.id)
  const duplicate = hasBotGroupPreset(others, name.trim(), botKeys)
  const canSave = isBotGroupPresetComplete(name, botKeys) && !duplicate
  const save = () => {
    if (!canSave) {
      return
    }
    if (updateBotGroupPreset(preset.id, { name: name.trim(), botKeys })) {
      onDone()
    } else {
      saveFailed()
    }
  }
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        save()
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={`preset-name-${preset.id}`}>
          {t('bots.groups.presets.name', 'Preset name')}
        </Label>
        <Input
          id={`preset-name-${preset.id}`}
          autoFocus
          value={name}
          maxLength={BOT_GROUP_NAME_MAX_LENGTH}
          onChange={(event) => setName(event.target.value)}
        />
        {duplicate ? (
          <p className="text-xs text-muted-foreground">
            {t('bots.groups.presets.saved', 'Saved preset “{{name}}”', { name: name.trim() })}
          </p>
        ) : null}
      </div>
      <div className="grid gap-1.5">
        <div className="flex items-center justify-between">
          <Label id={`preset-bots-${preset.id}`}>{t('bots.groups.members', 'Members')}</Label>
          <span className="text-xs text-muted-foreground tabular-nums">
            {t('bots.groups.picked', '{{count}} picked', { count: botKeys.length })}
          </span>
        </div>
        <BotPickRows role="group" labelledBy={`preset-bots-${preset.id}`} compact>
          {bots.map((bot) => {
            const key = botRefKey(bot)
            const on = botKeys.includes(key)
            return (
              <BotGroupMemberRow
                key={key}
                bot={bot}
                purpose={purposes.get(key) ?? null}
                on={on}
                pop={false}
                disabled={false}
                showHost={manyHosts}
                compact
                onToggle={() =>
                  setBotKeys(on ? botKeys.filter((x) => x !== key) : [...botKeys, key])
                }
              />
            )
          })}
        </BotPickRows>
        {unavailable.length > 0 ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            {t('bots.groups.presets.unavailable', 'Not available now: {{count}}', {
              count: unavailable.length
            })}
            <Button
              type="button"
              variant="link-quiet"
              size="inlineText"
              onClick={() => setBotKeys(botKeys.filter((key) => !unavailable.includes(key)))}
            >
              {t('bots.groups.presets.removeUnavailable', 'Remove them')}
            </Button>
          </p>
        ) : null}
        {botKeys.length < 2 ? (
          <p className="text-xs text-muted-foreground">
            {t('bots.groups.needsTwoBots', 'A group needs at least two bots.')}
          </p>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          {t('bots.groups.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!canSave}>
          {t('bots.groups.save', 'Save')}
        </Button>
      </div>
    </form>
  )
}

/** The group's faces; hovering lists who is in it. */
function PresetFaces({
  members,
  unavailable
}: {
  members: readonly Bot[]
  unavailable: number
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <HoverCard openDelay={150} closeDelay={100}>
      <HoverCardTrigger asChild>
        {/* Not in the tab order: the dialog would focus it on open and pop the preview. Edit lists the bots. */}
        <span className="grid size-9.5 shrink-0 place-items-center rounded-md border border-input bg-input/30">
          <BotGroupFaceCluster members={members} compact />
        </span>
      </HoverCardTrigger>
      <HoverCardContent
        variant="row-details"
        side="bottom"
        align="start"
        className="w-auto max-w-64 min-w-40"
      >
        <ul className="grid gap-1.5">
          {members.map((bot) => (
            <li key={botRefKey(bot)} className="flex items-center gap-2">
              <BotAvatar bot={bot} className="size-5 rounded-md text-[10px]" />
              <span className="truncate">{bot.name}</span>
            </li>
          ))}
        </ul>
        {unavailable > 0 ? (
          <p className="mt-1.5 text-muted-foreground">
            {t('bots.groups.presets.unavailable', 'Not available now: {{count}}', {
              count: unavailable
            })}
          </p>
        ) : null}
      </HoverCardContent>
    </HoverCard>
  )
}

/** The New group name field's subtext once a name is typed: saves these bots as a preset. */
export function SaveBotGroupPresetLink({
  name,
  botKeys
}: {
  name: string
  botKeys: string[]
}): React.JSX.Element {
  const t = useTranslate()
  const saved = hasBotGroupPreset(useBotGroupPresets(), name, botKeys)
  if (saved) {
    return (
      <span className="min-w-0 truncate text-xs leading-4 text-muted-foreground">
        {t('bots.groups.presets.saved', 'Saved preset “{{name}}”', { name })}
      </span>
    )
  }
  const save = () => {
    if (!saveBotGroupPreset(name, botKeys)) {
      saveFailed()
    }
  }
  return (
    <button
      type="button"
      className="min-w-0 truncate text-xs leading-4 text-muted-foreground hover:text-foreground"
      onClick={save}
    >
      {t('bots.groups.presets.saveAs', 'Save as preset “{{name}}”', { name })}
    </button>
  )
}

export function SaveBotGroupPresetButton({
  name,
  botKeys,
  disabled
}: {
  name: string | null
  botKeys: string[]
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const presets = useBotGroupPresets()
  const saved = name !== null && hasBotGroupPreset(presets, name, botKeys)
  const save = () => {
    if (saved) {
      return
    }
    if (name && saveBotGroupPreset(name, botKeys)) {
      toast.success(t('bots.groups.presets.saved', 'Saved preset “{{name}}”', { name }))
    } else {
      saveFailed()
    }
  }
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={save}
      disabled={disabled || saved || !name || !isBotGroupPresetComplete(name, botKeys)}
    >
      {saved
        ? t('bots.groups.presets.savedButton', 'Preset saved')
        : t('bots.groups.presets.save', 'Save as preset')}
    </Button>
  )
}
