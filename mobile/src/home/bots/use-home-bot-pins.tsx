import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Pin, PinOff, type LucideIcon } from 'lucide-react-native'
import { AccessibilityInfo, type AccessibilityActionEvent } from 'react-native'
import { TransientToast, useTransientToast } from '../../components/feedback/TransientToast'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { homeBotFolders, type HomeBotFolderSource } from './home-bot-folders'
import * as store from './home-bot-pins'
import type { HomeBotRow, HomeBots } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'

type Choice = [id: string, label: string, icon: LucideIcon, disabled?: boolean]
export type HomeBotPinHandlers = {
  open: (key: string) => void
  run: (key: string, action: string) => void
}
/** What a row or folder that can be pinned takes. */
export type PinnableProps = { place?: store.HomeBotPlace; onPin: HomeBotPinHandlers }

/** What a row's sheet offers, moves dimmed at the ends and gone for a lone pin. */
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
export const pinRowProps = (key: string, { place, onPin }: PinnableProps, t: Translate) => ({
  onLongPress: () => {
    triggerMediumImpact()
    onPin.open(key)
  },
  accessibilityActions: pinChoices(place, t).flatMap(([name, label, , disabled]) =>
    disabled ? [] : [{ name, label }]
  ),
  onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) =>
    onPin.run(key, nativeEvent.actionName)
})

/** The Bots tab's folders and pins, with the sheet and messages that change them. */
export function useHomeBotPins(
  rows: readonly HomeBotRow[],
  source: HomeBotFolderSource,
  bottomInset: number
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
  const [menu, setMenu] = useState({ key: '', visible: false })
  const notice = useTransientToast()
  // Its own message: the other holds a plain one back while Undo shows.
  const problem = useTransientToast()

  const run: HomeBotPinHandlers['run'] = (key, action) => {
    if (!pinChoices(places.get(key), t).some(([id, , , off]) => id === action && !off)) {
      return
    }
    const failed = t('home.bots.pinsNotSaved', 'Couldn’t save pins')
    const save = (edit: store.PinEdit, done: () => void, lost = () => problem.showToast(failed)) =>
      void store.editHomeBotPins(computers, edit).then((ok) => (ok ? done() : lost()))
    const [pin = key] = store.resolvedPins([key], computers)
    if (action === 'up' || action === 'down') {
      const visible = store.resolvedPins([...places.keys()], computers)
      const announce = () => {
        const now = store.homeBotPlaces(store.readHomeBotPins().keys, titles.keys(), computers)
        AccessibilityInfo.announceForAccessibility(pinPlaceLabel(now.get(key), t) ?? '')
      }
      save((pins) => store.withPinMoved(pins, pin, action === 'up' ? -1 : 1, visible), announce)
      return
    }
    const pinning = action === 'pin'
    const at = pinning ? undefined : store.resolvedPins(keys, computers).indexOf(pin)
    const opens = places.size === (pinning ? 0 : 1)
    const add: store.PinEdit = (pins) => store.withPin(pins, pin, opens, at)
    const remove: store.PinEdit = (pins) => ({ ...pins, keys: pins.keys.filter((k) => k !== pin) })
    const [edit, back] = pinning ? [add, remove] : [remove, add]
    const name = titles.get(key) ?? ''
    const said = pinning
      ? t('home.bots.pinnedOne', 'Pinned {{name}}', { name })
      : t('home.bots.unpinnedOne', 'Unpinned {{name}}', { name })
    const undo = { label: t('bots.access.undo', 'Undo'), onPress: () => save(back, () => {}) }
    const retry = { label: t('common.retry', 'Retry'), onPress: () => latest.current(key, action) }
    save(
      edit,
      () => notice.showActionToast(said, undo),
      () => notice.showActionToast(failed, retry)
    )
  }
  const latest = useRef(run)
  useLayoutEffect(() => {
    latest.current = run
  })
  const [onPin] = useState<HomeBotPinHandlers>(() => ({
    open: (key) => setMenu({ key, visible: true }),
    run: (key, action) => latest.current(key, action)
  }))

  const place = places.get(menu.key)
  const overlay = (
    <>
      <ActionSheetModal
        visible={menu.visible}
        title={titles.get(menu.key)}
        centeredTitle
        message={problem.message ?? pinPlaceLabel(place, t)}
        actions={pinChoices(place, t).map(([id, label, icon, disabled]) => ({
          id,
          label,
          icon,
          disabled,
          group: id === 'unpin' ? 'unpin' : 'place',
          skipAutoClose: id === 'up' || id === 'down',
          onPress: () => run(menu.key, id)
        }))}
        onClose={() => setMenu({ ...menu, visible: false })}
      />
      <TransientToast
        message={menu.visible ? null : (problem.message ?? notice.message)}
        action={problem.message ? null : notice.action}
        bottomInset={bottomInset}
      />
    </>
  )
  return { folders, places, pinsFolded, onPin, overlay }
}

/** Feed's faces: bots that ask, as Home sorts them, then pins in their order, then the rest. */
export function useHomeBotFaces(
  { rows, folderSource: { routes } }: HomeBots,
  askingBotIds: ReadonlySet<string>
): readonly HomeBotRow[] {
  const keys = store.useHomeBotPinKeys()
  return useMemo(() => {
    const listed = keys.length > 0 ? rows.map((row) => row.key) : []
    const places = store.homeBotPlaces(keys, listed, store.homeComputers(routes))
    const rank = (row: HomeBotRow) =>
      botFaceState(row, askingBotIds) === 'ask'
        ? 0
        : (places.get(row.key)?.position ?? rows.length + 1)
    return places.size === 0 ? rows : [...rows].sort((a, b) => rank(a) - rank(b))
  }, [keys, rows, routes, askingBotIds])
}
