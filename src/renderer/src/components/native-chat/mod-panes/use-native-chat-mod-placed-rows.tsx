import { useMemo } from 'react'
import type { AgentSessionModPlacedRow } from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import {
  modPlacedRowTime,
  modRowsStartLoaded
} from '../../../../../shared/agent-session/mod-panes/mod-placed-row-time'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTimedRow } from '../conversation/slots/native-chat-timed-rows'
import { NativeChatModSite } from './NativeChatModSite'

const NONE: readonly AgentSessionModPlacedRow[] = []
const NO_MESSAGES: readonly NativeChatMessage[] = []

function ModPlacedRow({ row }: { row: AgentSessionModPlacedRow }): React.JSX.Element {
  const { id, plugin, requestId } = row
  const props = useMemo(() => ({ id, plugin }), [id, plugin])
  return (
    <NativeChatModSite component="Placed" instanceId={requestId} props={props}>
      {() => null}
    </NativeChatModSite>
  )
}

type TimedRows = readonly NativeChatTimedRow[]

/** Gives the same array back for the same rows: the list memoizes on it. */
function withOwnRows(own: TimedRows): (rows: TimedRows) => TimedRows {
  let last: { rows: TimedRows; merged: TimedRows } | null = null
  return (rows) => {
    if (own.length === 0) {
      return rows
    }
    if (last?.rows !== rows) {
      last = { rows, merged: [...rows, ...own] }
    }
    return last.merged
  }
}

/** The chat's timed rows with the ones mods put in the conversation (`$.ui.place`) among them. */
export function useNativeChatModPlacedRows(
  placed: readonly AgentSessionModPlacedRow[] = NONE,
  messages: readonly NativeChatMessage[],
  history: { status: string; hasOlder: boolean }
): (rows: TimedRows) => TimedRows {
  // Only a row the host could not date reads the messages.
  const unseen = placed.some((row) => row.at === null)
  const dates = unseen ? messages : NO_MESSAGES
  const noOlder =
    placed.length > 0 &&
    modRowsStartLoaded(messages, {
      ready: history.status === 'ready',
      hasOlder: history.hasOlder
    })
  return useMemo(() => {
    const own = placed.flatMap((row): NativeChatTimedRow[] => {
      const at = modPlacedRowTime(row, dates)
      return at === null
        ? []
        : [
            {
              key: `mod-placed:${row.requestId}`,
              at,
              noOlder,
              node: <ModPlacedRow row={row} />
            }
          ]
    })
    return withOwnRows(own)
  }, [dates, noOlder, placed])
}
