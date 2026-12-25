import { useState } from 'react'
import { ArrowUp, ArrowDown, Star, Flag, Bookmark, Diamond, Lightbulb } from 'lucide-react'
import {
  CustomStatuses,
  STATUS_COLORS,
  STATUS_ICONS,
  statusSlug,
  readStatusBackup,
  type CustomStatus
} from '../../../../../shared/bots/items/bot-item-custom-status'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter
} from '@/components/ui/dialog'
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'

const markerColors = {
  blue: 'text-theme-accent',
  green: 'text-status-success',
  orange: 'text-agent-question-text',
  gray: 'text-muted-foreground'
}
const glyphs = {
  star: Star,
  flag: Flag,
  bookmark: Bookmark,
  diamond: Diamond,
  lightbulb: Lightbulb
}

export function StatusMarker({
  color,
  icon = 'dot'
}: Pick<CustomStatus, 'color' | 'icon'>): React.JSX.Element {
  const className = markerColors[color]
  if (icon === 'dot') {
    return (
      <span
        aria-hidden
        className={`inline-block size-2.5 shrink-0 rounded-full bg-current ${className}`}
      />
    )
  }
  const Glyph = glyphs[icon]
  return <Glyph aria-hidden className={`size-3.5 shrink-0 ${className}`} strokeWidth={2.25} />
}

async function saveStatuses(save: () => Promise<boolean>, close: () => void, finish: () => void) {
  try {
    if (await save()) {
      close()
    }
  } finally {
    finish()
  }
}

export function BotItemCustomStatuses({
  botId,
  initial,
  save,
  close
}: {
  botId: string
  initial: CustomStatus[]
  save: (rows: CustomStatus[], expected: CustomStatus[]) => Promise<boolean>
  close: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [expected] = useState(initial)
  const [rows, setRows] = useState<(CustomStatus & { draftId?: string })[]>(initial)
  const [busy, setBusy] = useState(false)
  const [backup, setBackup] = useState('')
  const restored = readStatusBackup(botId, backup)
  const icons = {
    dot: t('bots.items.custom.dot', 'Dot'),
    star: t('bots.items.custom.star', 'Star'),
    flag: t('bots.items.custom.flag', 'Flag'),
    bookmark: t('bots.items.custom.bookmark', 'Bookmark'),
    diamond: t('bots.items.custom.diamond', 'Diamond'),
    lightbulb: t('bots.items.custom.lightbulb', 'Lightbulb')
  }
  const colors = {
    blue: t('bots.items.custom.blue', 'Blue'),
    green: t('bots.items.custom.green', 'Green'),
    orange: t('bots.items.custom.orange', 'Orange'),
    gray: t('bots.items.custom.gray', 'Gray')
  }
  const parsed = CustomStatuses.safeParse(
    rows.map(({ draftId: _draftId, ...row }) => ({ ...row, key: row.key || statusSlug(row.name) }))
  )
  const change = (index: number, patch: Partial<CustomStatus>) =>
    setRows(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  const move = (i: number, step: number) => {
    const next = [...rows]
    next.splice(i + step, 0, ...next.splice(i, 1))
    setRows(next)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          close()
        }
      }}
    >
      <DialogContent scrollable>
        <DialogHeader>
          <DialogTitle>{t('bots.items.custom.title', 'Manage statuses')}</DialogTitle>
          <DialogDescription>
            {t(
              'bots.items.custom.help',
              'Open groups appear before Planned. They never go stale or schedule check-backs. Archiving keeps existing items and removes the choice from the menu.'
            )}
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={busy} className="space-y-3">
          {rows.map((row, i) => (
            <div
              role="group"
              aria-label={row.name || String(i + 1)}
              key={row.draftId ?? row.key}
              className="space-y-1"
            >
              <div className="flex items-center gap-1">
                <Input
                  className="min-w-0 flex-1"
                  value={row.name}
                  maxLength={40}
                  placeholder={t('bots.items.custom.name', 'Status name')}
                  aria-label={t('bots.items.custom.name', 'Status name')}
                  onChange={(e) => change(i, { name: e.target.value })}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <Select
                  value={row.icon ?? 'dot'}
                  onValueChange={(value) => {
                    const icon = STATUS_ICONS.find((choice) => choice === value)
                    if (icon) {
                      change(i, { icon })
                    }
                  }}
                >
                  <SelectTrigger size="xs" aria-label={t('bots.items.custom.icon', 'Icon')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_ICONS.map((icon) => (
                      <SelectItem value={icon} key={icon}>
                        <StatusMarker color={row.color} icon={icon} /> {icons[icon]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  value={row.color}
                  onValueChange={(value) => {
                    const color = STATUS_COLORS.find((c) => c === value)
                    if (color) {
                      change(i, { color })
                    }
                  }}
                >
                  <SelectTrigger size="xs" aria-label={t('bots.items.custom.color', 'Color')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STATUS_COLORS.map((c) => (
                      <SelectItem value={c} key={c}>
                        <StatusMarker color={c} /> {colors[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={t('bots.items.custom.up', 'Move up')}
                  disabled={!i}
                  onClick={() => move(i, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={t('bots.items.custom.down', 'Move down')}
                  disabled={i === rows.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown />
                </Button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <code className="truncate text-xs text-muted-foreground">
                  {t('bots.items.custom.cli', 'CLI {{command}}', {
                    command: `--status ${row.key || statusSlug(row.name)}`
                  })}
                </code>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    row.key
                      ? change(i, { archived: !row.archived })
                      : setRows(rows.filter((_, n) => n !== i))
                  }
                >
                  {!row.key
                    ? t('bots.items.custom.remove', 'Remove')
                    : row.archived
                      ? t('bots.items.custom.restore', 'Restore')
                      : t('bots.items.custom.archive', 'Archive')}
                </Button>
              </div>
            </div>
          ))}
          <Button
            variant="outline"
            size="xs"
            disabled={rows.length >= 24}
            onClick={() =>
              setRows([
                ...rows,
                { name: '', key: '', color: 'blue', draftId: createNonSecureContextUuid() }
              ])
            }
          >
            {t('bots.items.custom.add', 'Add status')}
          </Button>
          {expected.length > 0 ? (
            <details className="text-xs">
              <summary className="cursor-pointer">
                {t('bots.items.custom.backup', 'Back up saved statuses')}
              </summary>
              <p className="my-2">
                {t(
                  'bots.items.custom.helpBackup',
                  'Before using an older version, copy this text somewhere safe. Older versions can erase status names, icons and colors.'
                )}
              </p>
              <Input
                readOnly
                aria-label={t('bots.items.custom.backup', 'Back up saved statuses')}
                onFocus={(e) => e.currentTarget.select()}
                value={JSON.stringify({ botId, itemStatuses: expected })}
              />
            </details>
          ) : rows.length === 0 ? (
            <details className="text-xs">
              <summary className="cursor-pointer">
                {t('bots.items.custom.recover', 'Restore from a backup')}
              </summary>
              <p className="my-2">
                {t(
                  'bots.items.custom.helpRestore',
                  'Paste a backup from this bot. Review the statuses before saving.'
                )}
              </p>
              <Input
                aria-label={t('bots.items.custom.recover', 'Restore from a backup')}
                value={backup}
                onChange={(e) => setBackup(e.target.value)}
              />
              {backup && !restored ? (
                <p role="alert">
                  {t('bots.items.custom.invalidBackup', 'Use a valid status backup from this bot.')}
                </p>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={!restored}
                onClick={() => {
                  if (restored) {
                    setRows(restored)
                    setBackup('')
                  }
                }}
              >
                {t('bots.items.custom.preview', 'Preview statuses')}
              </Button>
            </details>
          ) : null}
          {!parsed.success ? (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'bots.items.custom.invalid',
                'Use unique names and keys. Built-in statuses are reserved.'
              )}
            </p>
          ) : null}
        </fieldset>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t('bots.items.custom.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={busy || !parsed.success || rows.length === 0}
            onClick={async () => {
              if (!parsed.success) {
                return
              }
              setBusy(true)
              await saveStatuses(
                () => save(parsed.data, expected),
                close,
                () => setBusy(false)
              )
            }}
          >
            {t('bots.items.custom.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
