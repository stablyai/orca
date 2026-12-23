import type { BotItemNoteView } from '../../../../../../src/shared/bots/bot-item-note'
import { MobileBotItemStatusIcon } from '../../../../bots/items/MobileBotItemStatusIcon'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatSheetGroups } from '../kit/MobileNativeChatDetailsSheet'
import { botItemsCardState, type BotItemsCardRow } from './mobile-native-chat-bot-items-card'

/** Items a turn touched, in a sheet: each one's title and where it ended up, opening the item. */
export function MobileNativeChatBotItemList({
  rows,
  note,
  open
}: {
  rows: readonly BotItemsCardRow[]
  note: BotItemNoteView
  open: ((itemUid: string) => void) | null
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <MobileNativeChatSheetGroups>
      <ListGroup>
        {rows.map((row) => (
          <ListRow
            key={row.key}
            leading={<MobileBotItemStatusIcon status={row.item.status} size={18} />}
            title={row.item.title}
            wrapTitle
            subtitle={botItemsCardState(row, note, t).text}
            navigates={open !== null}
            onPress={open ? () => open(row.item.uid) : undefined}
          />
        ))}
      </ListGroup>
    </MobileNativeChatSheetGroups>
  )
}
