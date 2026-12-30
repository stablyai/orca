import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import {
  isPrimaryDeviceAttributesQuerySequence,
  isTerminalPixelSizeQuerySequence
} from '#shared/terminal/protocol/queries/terminal-reply-query-extraction'
import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'

type AnsweredQueries = PtyDataMeta['answeredQueries']

/** A pane answers these without knowing what the terminal shows. */
export function isAnsweredByPane(query: string): boolean {
  return isTerminalPixelSizeQuerySequence(query) || isPrimaryDeviceAttributesQuerySequence(query)
}

/** Output that still goes to the terminal, which must not answer again. */
export function withoutAnsweredQueries(data: string, answered: AnsweredQueries): string {
  if (!answered) {
    return data
  }
  let rest = ''
  let end = 0
  const { queries } = scanTerminalReplyQuerySequences(
    data,
    0,
    EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  )
  for (const query of queries) {
    // The color scheme mode is a state as well.
    if (query.data.includes('2031') || (answered !== 'all' && !isAnsweredByPane(query.data))) {
      continue
    }
    rest += data.slice(end, query.startSeq)
    end = query.endSeq
  }
  return rest + data.slice(end)
}

/** Holds output back whose queries have their answers. */
export function holdAnswered(
  data: string,
  meta: PtyDataMeta | undefined,
  answeredQueries: AnsweredQueries
): { data: string; meta: PtyDataMeta | undefined } {
  const rest = withoutAnsweredQueries(data, answeredQueries)
  return rest === data
    ? { data, meta }
    : {
        data: rest,
        meta: {
          ...meta,
          rawLength: meta?.rawLength ?? data.length,
          unstrippedData: meta?.unstrippedData ?? data,
          answeredQueries
        }
      }
}
