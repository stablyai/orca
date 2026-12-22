import { Fragment, useMemo, useState } from 'react'
import { arrangeByFolders } from '../../../../src/shared/bots/bot-folder-mirror'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'
import { MobileHomeBotListRow, type HomeBotAskLine } from './MobileHomeBotListRow'
import { sameNameKeys } from './MobileHomeBotRow'

/**
 * The Bots tab's list, laid out as Sessions: "Needs you" first, one line per asking bot saying what it
 * asks; then the desktop's folders as headings that fold, then the bots in no folder. A search shows
 * one flat list.
 */
export function MobileHomeBotsList(props: {
  rows: readonly HomeBotRow[]
  listedRows: readonly HomeBotRow[]
  folders: readonly HomeBotFolder[]
  query: string
  narrowed: boolean
  /** Each asking bot's line, by row key, newest ask first. */
  asks: ReadonlyMap<string, HomeBotAskLine>
  /** Every ask behind those lines, for the heading's badge. */
  askCount: number
  askingBotIds: ReadonlySet<string>
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const t = useMobileTranslation()
  const { rows, listedRows, folders, asks, narrowed } = props
  const arranged = useMemo(() => {
    const asking = [...asks.keys()].flatMap((key) => listedRows.filter((row) => row.key === key))
    const rest = listedRows.filter((row) => !asks.has(row.key))
    const { loose, folders: filed } = arrangeByFolders(
      rest,
      { folders: [...folders] },
      (row) => row.key
    )
    const hostLabels = new Map(folders.map((folder) => [folder.id, folder.hostLabel]))
    const names = new Map<string, number>()
    for (const { name } of filed) {
      names.set(name, (names.get(name) ?? 0) + 1)
    }
    return {
      asking,
      loose,
      folders: filed.map((folder) => ({
        ...folder,
        // Two desktops' folders with one name say whose each is.
        title:
          (names.get(folder.name) ?? 0) > 1 && hostLabels.get(folder.id)
            ? `${folder.name} · ${hostLabels.get(folder.id)}`
            : folder.name
      }))
    }
  }, [listedRows, folders, asks])
  const named = useMemo(() => {
    const keys = sameNameKeys(narrowed ? rows : listedRows)
    const words = props.query.trim().toLowerCase()
    if (narrowed && words) {
      // A row its computer's name found says which computer that is.
      for (const { key, title, hostLabel } of rows) {
        if (!title.toLowerCase().includes(words) && hostLabel.toLowerCase().includes(words)) {
          keys.add(key)
        }
      }
    }
    return keys
  }, [narrowed, rows, listedRows, props.query])
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  // Seed once per folder so a refresh cannot change the phone's disclosure state.
  let seeded: Map<string, boolean> | undefined
  for (const folder of arranged.folders) {
    if (!folds.has(folder.id)) {
      seeded ??= new Map(folds)
      seeded.set(folder.id, folder.folded)
    }
  }
  if (seeded) {
    setFolds(seeded)
  }
  if (rows.length === 0) {
    return null
  }
  const list = (members: readonly HomeBotRow[]) =>
    members.map((row) => (
      <MobileHomeBotListRow
        key={row.key}
        row={row}
        state={botFaceState(row, props.askingBotIds)}
        ask={asks.get(row.key)}
        nameComputer={named.has(row.key)}
        onOpen={props.onOpen}
      />
    ))
  if (narrowed) {
    return list(rows)
  }
  const { asking, loose } = arranged
  let first = true
  const heading = () => {
    const was = first
    first = false
    return was
  }
  return (
    <>
      {asking.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            prominent
            title={t('agents.sections.needsYou', 'Needs you')}
            badge={{
              count: props.askCount,
              label:
                props.askCount === 1
                  ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
                  : t('agents.sections.needYouCount_other', '{{count}} need you', {
                      count: props.askCount
                    })
            }}
            first={heading()}
          />
          {list(asking)}
        </>
      ) : null}
      {arranged.folders.map((folder) => {
        const folded = folds.get(folder.id) ?? folder.folded
        return (
          <Fragment key={folder.id}>
            <MobileHomeSectionHeading
              prominent
              title={folder.title}
              count={folded ? folder.rows.length : undefined}
              expanded={!folded}
              onToggle={() => setFolds((prev) => new Map(prev).set(folder.id, !folded))}
              first={heading()}
            />
            {folded ? null : list(folder.rows)}
          </Fragment>
        )
      })}
      {loose.length > 0 && (asking.length > 0 || arranged.folders.length > 0) ? (
        <MobileHomeSectionHeading
          prominent
          title={t('home.bots.otherBots', 'Other bots')}
          first={heading()}
        />
      ) : null}
      {list(loose)}
    </>
  )
}
