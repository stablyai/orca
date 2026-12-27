import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Pin, PinOff, Settings, type LucideIcon } from 'lucide-react-native'
import { AccessibilityInfo, type AccessibilityActionEvent } from 'react-native'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { useWhileActive } from '../tabs/use-while-active'
import { homeBotFolders, type HomeBotFolderSource } from './home-bot-folders'
import { homeBotRowSettings, homeBotTakesSettings } from './home-bot-row-settings'
import * as store from './home-bot-pins'
import type { HomeBotRow, HomeBots } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'

type Choice = [id: string, label: string, icon: LucideIcon, disabled?: boolean]
export type HomeBotPinHandlers = {
  open: (key: string) => void
  run: (key: string, action: string) => void
}
/** What a row or folder that can be pinned takes. */
export type PinnableProps = {
  place?: store.HomeBotPlace
  onPin: HomeBotPinHandlers
  /** A bot whose sheet also opens its settings. */
  settings?: boolean
}

/** What a row's sheet offers: a bot's settings, then its pin choices. */
function sheetChoices(
  place: store.HomeBotPlace | undefined,
  settings: boolean | undefined,
  t: Translate
): Choice[] {
  const choices = pinChoices(place, t)
  return settings
    ? [['settings', t('bots.sheet.settings', 'Settings'), Settings], ...choices]
    : choices
}

/** The pin choices, moves dimmed at the ends and gone for a lone pin. */
function pinChoices(place: store.HomeBotPlace | undefined, t: Translate): Choice[] {
  if (!place) {
    return [['pin', t('hostScreen.hostScreenOverlays.pin', 'Pin'), Pin]]
  }
  const { position, count } = place
  const choices: Choice[] = [
    ['up', t('components.dragReorderRow.moveUp', 'Move up'), ArrowUp, position === 1],
    ['down', t('components.dragReorderRow.moveDown', 'Move down'), ArrowDown, position === count],
    ['unpin', t('hostScreen.hostScreenOverlays.unpin', 'Unpin'), PinOff]
  ]
  return count === 1 ? choices.slice(2) : choices
}

export const pinPlaceLabel = (place: store.HomeBotPlace | undefined, t: Translate) =>
  place && t('home.bots.pinPlace', 'Pinned, {{position}} of {{count}}', place)

/** A row's hold, and as screen reader actions the choices that aren't dimmed. */
export const pinRowProps = (
  key: string,
  { place, onPin, settings }: PinnableProps,
  t: Translate
) => ({
  onLongPress: () => {
    triggerMediumImpact()
    onPin.open(key)
  },
  accessibilityActions: sheetChoices(place, settings, t).flatMap(([name, label, , disabled]) =>
    disabled ? [] : [{ name, label }]
  ),
  onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) =>
    onPin.run(key, nativeEvent.actionName)
})

/** The Bots tab's folders and pins, with the sheet and messages that change them. */
export function useHomeBotPins(
  rows: readonly HomeBotRow[],
  source: HomeBotFolderSource,
  bottomInset: number,
  home: { onOpenBot: (row: HomeBotRow, paneKey?: string) => void }
) {
  const t = useMobileTranslation()
  const { keys, folded: pinsFolded } = store.useHomeBotPinState()
  const { folders, computers, titles } = useMemo(() => {
    const folders = homeBotFolders(source)
    const titles = new Map(rows.map((row) => [row.key, row.title]))
    folders.forEach((folder) => titles.set(folder.pinKey, folder.name))
    return { folders, computers: store.homeComputers(source.routes), titles }
  }, [rows, source])
  const places = useMemo(
    () => store.homeBotPlaces(keys, titles.keys(), computers),
    [keys, titles, computers]
  )
  const [menu, setMenu] = useState({ key: '', visible: false, failed: '' })
  const notice = useTransientToast()
  // Its own message: the other holds a plain one back while Retry shows.
  const problem = useTransientToast()

  // Found among the rows as they are now: none once the bot is gone or its computer is down.
  const settingsOf = (key: string) => {
    const row = rows.find((entry) => entry.key === key)
    return row && homeBotRowSettings(row, true, home.onOpenBot)
  }

  const run: HomeBotPinHandlers['run'] = (key, action) => {
    if (action === 'settings') {
      settingsOf(key)?.()
      return
    }
    if (!pinChoices(places.get(key), t).some(([id, , , off]) => id === action && !off)) {
      return
    }
    const failed = t('home.bots.pinsNotSaved', 'Couldn’t save pins')
    const pin = store.resolvedPin(key, computers)
    const listed = new Set(Array.from(titles.keys(), (row) => store.resolvedPin(row, computers)))
    const warn = () => problem.showToast(failed)
    const save = (edit: store.PinEdit, done: () => void, lost = warn) =>
      void store.editHomeBotPins(computers, edit).then((before) => {
        setMenu((was) => ({ ...was, failed: !before ? key : was.failed === key ? '' : was.failed }))
        return before ? done() : lost()
      })
    if (action === 'up' || action === 'down') {
      const announce = () => {
        const now = store.homeBotPlaces(store.readHomeBotPins().keys, titles.keys(), computers)
        AccessibilityInfo.announceForAccessibility(pinPlaceLabel(now.get(key), t) ?? '')
      }
      save((pins) => store.withPinMoved(pins, pin, action === 'up' ? -1 : 1, listed), announce)
      return
    }
    const pinning = action === 'pin'
    const add: store.PinEdit = (pins) => store.withPin(pins, pin, listed)
    const remove: store.PinEdit = (pins) => ({ ...pins, keys: pins.keys.filter((k) => k !== pin) })
    const name = titles.get(key) ?? ''
    const said = pinning
      ? t('home.bots.pinnedOne', 'Pinned {{name}}', { name })
      : t('home.bots.unpinnedOne', 'Unpinned {{name}}', { name })
    const retry = { label: t('common.retry', 'Retry'), onPress: () => latest.current(key, action) }
    save(
      pinning ? add : remove,
      () => AccessibilityInfo.announceForAccessibility(said),
      () => notice.showActionToast(failed, retry)
    )
  }
  const latest = useRef(run)
  useLayoutEffect(() => {
    latest.current = run
  })
  const [onPin] = useState<HomeBotPinHandlers>(() => ({
    open: (key) => setMenu((was) => ({ ...was, key, visible: true })),
    run: (key, action) => latest.current(key, action)
  }))

  const { showToast } = notice
  const onFoldPins = useCallback(
    (folded: boolean) =>
      void store.foldHomeBotPins(folded).then((before) => {
        if (!before) {
          showToast(t('home.bots.pinsNotSaved', 'Couldn’t save pins'))
        }
      }),
    [showToast, t]
  )

  // A Retry goes once its pin is saved some other way.
  const noticed = notice.action && !menu.failed ? null : notice.message
  const place = useWhileActive(places.get(menu.key), menu.visible)
  const pressed = rows.find((entry) => entry.key === menu.key)
  const settings = useWhileActive(!!pressed && homeBotTakesSettings(pressed), menu.visible)
  const overlay = (
    <>
      <ActionSheetModal
        visible={menu.visible}
        title={titles.get(menu.key)}
        centeredTitle
        message={(menu.failed === menu.key && problem.message) || pinPlaceLabel(place, t)}
        actions={sheetChoices(place, settings, t).map(([id, label, icon, disabled]) => ({
          id,
          label,
          icon,
          disabled,
          group: id === 'unpin' || id === 'settings' ? id : 'place',
          skipAutoClose: id === 'up' || id === 'down',
          // Settings open on another screen, so they wait for this sheet's native modal to unmount.
          closeBeforePress: id === 'settings',
          // Read as it runs: the sheet has slid away by then.
          onPress: () => latest.current(menu.key, id)
        }))}
        onClose={() => setMenu((was) => ({ ...was, visible: false }))}
      />
      <TransientToast
        message={menu.visible ? null : (menu.failed && problem.message) || noticed}
        action={menu.failed && problem.message ? null : notice.action}
        bottomInset={bottomInset}
      />
    </>
  )
  return { folders, titles, places, pinsFolded, onFoldPins, onPin, overlay }
}

const NOBODY: ReadonlySet<string> = new Set()

/** Feed's faces: bots that ask, as Home sorts them, then pins in their order, then the rest. */
export function useHomeBotFaces(
  { rows, folderSource: { routes } }: HomeBots,
  askingBotIds: ReadonlySet<string>
): readonly HomeBotRow[] {
  const keys = store.useHomeBotPinKeys()
  // Clock ticks rebuild the routes and the asks; only a change in what they say reorders the faces.
  const named = store.homeComputers(keys.length > 0 ? routes : [])
  const computers = useKeptByKey([...named].join(), named)
  const places = useMemo(() => {
    const listed = keys.length > 0 ? rows.map((row) => row.key) : []
    return store.homeBotPlaces(keys, listed, computers)
  }, [keys, rows, computers])
  const askers = places.size > 0 ? askingBotIds : NOBODY
  const [kept, setKept] = useState(askers)
  const same = kept.size === askers.size && [...askers].every((id) => kept.has(id))
  if (!same) {
    setKept(askers)
  }
  const asking = same ? kept : askers
  return useMemo(() => {
    const rank = (row: HomeBotRow) =>
      botFaceState(row, asking) === 'ask' ? 0 : (places.get(row.key)?.position ?? rows.length + 1)
    return places.size === 0 ? rows : [...rows].sort((a, b) => rank(a) - rank(b))
  }, [places, rows, asking])
}
