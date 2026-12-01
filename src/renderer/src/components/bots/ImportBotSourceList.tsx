// The bots found in other apps, one to pick, in New group's rows; searchable once the list is long.
import React, { useMemo } from 'react'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_IMPORT_APP_LABELS } from '../../../../shared/bots/bot-import'
import { botInitial } from '../../../../shared/bots/bot-avatar-fallback'
import { BotAvatarTile } from './BotAvatar'
import { BotPickRow, BotPickRows } from './BotPickList'
import type { BotImportSourcesRead } from './bot-import-sources'
import type { BotPickSearch } from './use-bot-pick-search'
import type { ImportPick } from './ImportBotDialog'

export function importPickKey(pick: ImportPick): string {
  return `${pick.source.app}:${pick.bot.agent}`
}

/** Every bot the read found, as rows the search matches by name and app. */
export function useImportPickCandidates(read: BotImportSourcesRead) {
  return useMemo(
    () =>
      read.status === 'ready'
        ? read.sources.flatMap((source) =>
            source.bots.map((bot) => {
              const item = { source, bot }
              return {
                item,
                key: importPickKey(item),
                name: bot.name,
                source: BOT_IMPORT_APP_LABELS[source.app]
              }
            })
          )
        : [],
    [read]
  )
}

export function ImportBotSourceList({
  ref,
  search,
  pickedKey,
  poppedKey,
  disabled,
  onPick
}: {
  ref?: React.Ref<HTMLDivElement>
  search: BotPickSearch<ImportPick>
  pickedKey: string | null
  poppedKey: string | null
  disabled: boolean
  onPick: (pick: ImportPick) => void
}): React.JSX.Element {
  const t = useTranslate()
  const rows = search.results.map((row) => {
    const { item: pick, key, name, nameRanges, sourceRanges } = row
    const app = BOT_IMPORT_APP_LABELS[pick.source.app]
    const kind =
      pick.source.app === 'hermes'
        ? pick.bot.agent === 'default'
          ? t('bots.import.defaultProfile', 'default profile')
          : t('bots.import.profile', 'profile')
        : t('bots.import.agent', 'agent')
    // The app stays in a row imported before, so a search by app still shows what matched.
    const detail = pick.bot.importedAs
      ? `${app} · ${t('bots.import.importedAs', 'imported before as {{bot}}', {
          bot: pick.bot.importedAs.name
        })}`
      : t('bots.import.rowDetail', '{{app}} {{kind}}', { app, kind })
    const offset = detail.indexOf(app)
    const option = (
      <BotPickRow
        key={key}
        pickKey={key}
        picture={<BotAvatarTile src={null} fallback={botInitial(name)} className="size-7" />}
        name={name}
        nameRanges={nameRanges}
        detail={detail}
        detailRanges={
          offset === -1
            ? undefined
            : sourceRanges?.map(({ start, end }) => ({ start: start + offset, end: end + offset }))
        }
        on={key === pickedKey}
        pop={poppedKey === key}
        active={row.optionId === search.activeId}
        {...(search.searching ? search.optionProps(row) : undefined)}
      />
    )
    return search.searching ? (
      option
    ) : (
      <RadioGroupItemSlot key={key} value={key} disabled={disabled}>
        {option}
      </RadioGroupItemSlot>
    )
  })
  return (
    <div ref={ref}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <Label id="bot-import-sources">{t('bots.import.bringOver', 'Bring over')}</Label>
        <span className="text-xs leading-none text-muted-foreground tabular-nums">
          {search.filtering ? search.resultCount : null}
        </span>
      </div>
      <BotPickRows search={search} labelledBy="bot-import-sources">
        {search.searching ? (
          rows
        ) : (
          <RadioGroup
            aria-labelledby="bot-import-sources"
            value={pickedKey ?? ''}
            onValueChange={(key) => {
              const next = search.results.find((row) => row.key === key)
              if (next) {
                onPick(next.item)
              }
            }}
            layout="rows"
          >
            {rows}
          </RadioGroup>
        )}
      </BotPickRows>
    </div>
  )
}
