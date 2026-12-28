import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ListTodo,
  MessageSquare,
  Pause,
  Pin,
  PinOff,
  Play,
  Settings,
  type LucideIcon
} from 'lucide-react-native'
import { useQueryClient } from '@tanstack/react-query'
import { AccessibilityInfo, type AccessibilityActionEvent } from 'react-native'
import { botPlaceClient, useOpenBotHome } from '../../bots/chats/use-open-bot-home'
import { botSaveErrorMessage } from '../../bots/core/mobile-bot-sheet-copy'
import { BOT_SETTINGS_OPEN_PANE_KEY } from '../../bots/items/bot-items-page-host'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { BotOpeningToast } from './BotOpeningToast'
import { setHomeBotPaused, type BotRow } from './home-bot-paused'
import { useTransientToast } from '../../components/feedback/TransientToast'
import { ActionSheetModal } from '../../components/sheets/ActionSheetModal'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerError, triggerMediumImpact } from '../../platform/haptics/haptics'
import { useWhileActive } from '../tabs/use-while-active'
import { homeBotFolders, type HomeBotFolder, type HomeBotFolderSource } from './home-bot-folders'
import * as store from './home-bot-pins'
import type { HomeBotRow, HomeBots } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'
import { failToast } from '../../components/feedback/fail-toast'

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

/** What a row's sheet offers: a bot's own screens, then its place, then what changes it. */
function rowChoices(
  row: HomeBotRow | undefined,
  place: store.HomeBotPlace | undefined,
  t: Translate
): Choice[] {
  const pins = pinChoices(place, t)
  if (row?.kind !== 'bot') {
    return pins
  }
  return [
    ['chat', t('bots.items.activity.openChat', 'Open chat'), MessageSquare],
    ...(row.offline
      ? []
      : ([
          ['items', t('bots.items.tab', 'Items'), ListTodo],
          ['settings', t('bots.sheet.settings', 'Settings'), Settings]
        ] satisfies Choice[])),
    ...pins,
    // A kept row's computer isn't answering yet, so it takes no change.
    ...(row.dot === null
      ? []
      : ([
          row.bot.paused
            ? ['resume', t('bots.webhooks.resume', 'Resume'), Play]
            : ['pause', t('bots.webhooks.pause', 'Pause'), Pause]
        ] satisfies Choice[]))
  ]
}

const CHOICE_GROUPS: Readonly<Record<string, string>> = {
  chat: 'open',
  items: 'open',
  settings: 'open',
  up: 'place',
  down: 'place'
}

/** A row's hold, and as screen reader actions the choices that aren't dimmed. */
const rowProps = (key: string, choices: readonly Choice[], onPin: HomeBotPinHandlers) => ({
  onLongPress: () => {
    triggerMediumImpact()
    onPin.open(key)
  },
  accessibilityActions: choices.flatMap(([name, label, , disabled]) =>
    disabled ? [] : [{ name, label }]
  ),
  onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) =>
    onPin.run(key, nativeEvent.actionName)
})

export const pinRowProps = (key: string, { place, onPin }: PinnableProps, t: Translate) =>
  rowProps(key, pinChoices(place, t), onPin)

/** `onAsk`: what the line of an asking bot opens, which a screen reader can't reach inside the row. */
export function botRowProps(
  row: HomeBotRow,
  { place, onPin }: PinnableProps,
  t: Translate,
  onAsk?: () => void
) {
  const props = rowProps(row.key, rowChoices(row, place, t), onPin)
  if (!onAsk) {
    return props
  }
  return {
    ...props,
    accessibilityActions: [
      { name: 'ask', label: t('bots.needs.answer', 'Answer…') },
      ...props.accessibilityActions
    ],
    onAccessibilityAction: (event: AccessibilityActionEvent) =>
      event.nativeEvent.actionName === 'ask' ? onAsk() : props.onAccessibilityAction(event)
  }
}

/** The Bots tab's folders and pins, with the sheet a held row opens and its messages. */
export function useHomeBotPins(
  rows: readonly HomeBotRow[],
  source: HomeBotFolderSource,
  bottomInset: number,
  onCancelOpening: (() => void) | null,
  home: {
    onOpenBot: (row: HomeBotRow) => void
    clientOf: (pairedHostId: string) => RpcClient | null
  },
  overrideFolders?: readonly HomeBotFolder[]
) {
  const t = useMobileTranslation()
  const queryClient = useQueryClient()
  const openBotHome = useOpenBotHome({ standalone: true })
  const { keys, folded: pinsFolded } = store.useHomeBotPinState()
  const { folders, computers, titles } = useMemo(() => {
    const folders = overrideFolders ? [...overrideFolders] : homeBotFolders(source)
    const titles = new Map(rows.map((row) => [row.key, row.title]))
    folders.forEach((folder) => titles.set(folder.pinKey, folder.name))
    return { folders, computers: store.homeComputers(source.routes), titles }
  }, [rows, source, overrideFolders])
  const places = useMemo(
    () => store.homeBotPlaces(keys, titles.keys(), computers),
    [keys, titles, computers]
  )
  const [menu, setMenu] = useState({ key: '', visible: false, failed: '' })
  const notice = useTransientToast()
  // Its own message: the other holds a plain one back while Retry shows.
  const problem = useTransientToast()

  const setPaused = (row: BotRow, paused: boolean) => {
    const paired = home.clientOf(row.pairedHostId)
    if (paired) {
      void setHomeBotPaused(row, paused, botPlaceClient(paired, row), queryClient).catch(
        (error: unknown) => {
          triggerError()
          notice.showToast(
            isHostNotConnectedError(error)
              ? botSaveErrorMessage(error, row.hostLabel)
              : t('bots.saveFailed', 'Couldn’t save')
          )
        }
      )
    }
  }

  const run: HomeBotPinHandlers['run'] = (key, action) => {
    const row = rows.find((entry) => entry.key === key)
    if (!rowChoices(row, places.get(key), t).some(([id, , , off]) => id === action && !off)) {
      return
    }
    if (row?.kind === 'bot') {
      switch (action) {
        case 'chat':
          return home.onOpenBot(row)
        case 'items':
          return openBotHome(row, row.bot, { itemsList: true })
        case 'settings':
          return openBotHome(row, row.bot, { paneKey: BOT_SETTINGS_OPEN_PANE_KEY, itemOnly: true })
        case 'pause':
        case 'resume':
          return setPaused(row, action === 'pause')
      }
    }
    const failed = t('home.bots.pinsNotSaved', 'Couldn’t save pins')
    const pin = store.resolvedPin(key, computers)
    const listed = new Set(Array.from(titles.keys(), (row) => store.resolvedPin(row, computers)))
    const warn = () => failToast(problem.showToast, failed)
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
      () => failToast(notice.showActionToast, failed, retry)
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
          failToast(showToast, t('home.bots.pinsNotSaved', 'Couldn’t save pins'))
        }
      }),
    [showToast, t]
  )

  // A Retry goes once its pin is saved some other way.
  const noticed = notice.action && !menu.failed ? null : notice.message
  const place = useWhileActive(places.get(menu.key), menu.visible)
  const held = useWhileActive(
    rows.find((entry) => entry.key === menu.key),
    menu.visible
  )
  const overlay = (
    <>
      <ActionSheetModal
        visible={menu.visible}
        title={titles.get(menu.key)}
        centeredTitle
        message={(menu.failed === menu.key && problem.message) || pinPlaceLabel(place, t)}
        actions={rowChoices(held, place, t).map(([id, label, icon, disabled]) => ({
          id,
          label,
          icon,
          disabled,
          group: CHOICE_GROUPS[id] ?? 'change',
          skipAutoClose: id === 'up' || id === 'down',
          // Another screen waits for this sheet's native modal to go.
          closeBeforePress: CHOICE_GROUPS[id] === 'open',
          onPress: () => latest.current(menu.key, id)
        }))}
        onClose={() => setMenu((was) => ({ ...was, visible: false }))}
      />
      <BotOpeningToast
        onCancel={menu.visible ? null : onCancelOpening}
        message={menu.visible ? null : (menu.failed && problem.message) || noticed}
        action={menu.failed && problem.message ? null : notice.action}
        bottomInset={bottomInset}
      />
    </>
  )
  return { folders, titles, places, pinsFolded, onFoldPins, onPin, overlay }
}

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
  const [kept, setKept] = useState(askingBotIds)
  const same = kept.size === askingBotIds.size && [...askingBotIds].every((id) => kept.has(id))
  if (!same) {
    setKept(askingBotIds)
  }
  const asking = same ? kept : askingBotIds
  return useMemo(() => {
    const rank = (row: HomeBotRow) =>
      botFaceState(row, asking) === 'ask' ? 0 : (places.get(row.key)?.position ?? rows.length + 1)
    return places.size === 0 && asking.size === 0
      ? rows
      : [...rows].sort((a, b) => rank(a) - rank(b))
  }, [places, rows, asking])
}
