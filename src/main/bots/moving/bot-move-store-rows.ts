// The items file's part in a move, refused where a newer Orca changed the file.
import type SyncDatabase from '../../sqlite/sync-database'
import { BotItemError } from '../items/bot-item-error'
import { BOT_ITEMS_MIGRATIONS } from '../items/bot-items-schema'
import {
  dropBotItemRows,
  exportBotItemRows,
  importBotItemRows,
  type BotMoveItemRows,
  type BotMoveRekey
} from './bot-move-rows'

export function botItemMoveRows(db: SyncDatabase, readOnly: boolean) {
  const writable = () => {
    if (readOnly) {
      throw new BotItemError(
        'items_read_only',
        'Items were updated by a newer Orca; update Orca to move a bot here.'
      )
    }
  }
  return {
    /** The version its rows are written in, compared before two computers move a bot. */
    schema: BOT_ITEMS_MIGRATIONS.length,
    export: (botId: string) => exportBotItemRows(db, botId),
    import: (rows: BotMoveItemRows, rekey: BotMoveRekey) => {
      writable()
      return importBotItemRows(db, rows, rekey)
    },
    drop: (uids: string[]) => {
      writable()
      dropBotItemRows(db, uids)
    }
  }
}
