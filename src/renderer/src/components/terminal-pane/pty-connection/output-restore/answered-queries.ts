import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import {
  isPrimaryDeviceAttributesQuerySequence,
  isTerminalPixelSizeQuerySequence,
  isTerminalVersionQuerySequence
} from '#shared/terminal/protocol/queries/terminal-reply-query-extraction'
import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'
import {
  replyTerminalPixelSizeQuery,
  replyTerminalVersionQuery
} from '../../emulation/terminal-capability-replies'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

type AnsweredQueries = PtyDataMeta['answeredQueries']

/** A pane answers these without knowing what the terminal shows. */
export function isAnsweredByPane(query: string): boolean {
  return (
    isTerminalPixelSizeQuerySequence(query) ||
    isTerminalVersionQuerySequence(query) ||
    isPrimaryDeviceAttributesQuerySequence(query)
  )
}

type QueryAnswers = Pick<
  ConnectPanePtySession,
  | 'pane'
  | 'sendDesktopQueryReplyImmediate'
  | 'terminalCapabilityRepliesDisposable'
  | 'salvageRendererQueriesFromDiscardedRestoreData'
>

export function answerQueries(session: QueryAnswers, queries: readonly string[]): void {
  let rest = ''
  for (const query of queries) {
    if (isPrimaryDeviceAttributesQuerySequence(query)) {
      session.terminalCapabilityRepliesDisposable.replyPrimaryDeviceAttributesQuery()
    } else if (
      !replyTerminalPixelSizeQuery(
        session.pane.terminal,
        session.sendDesktopQueryReplyImmediate,
        query
      ) &&
      !replyTerminalVersionQuery(session.sendDesktopQueryReplyImmediate, query)
    ) {
      rest += query
    }
  }
  session.salvageRendererQueriesFromDiscardedRestoreData(rest)
}

/** Answers what the terminal does not get now, unless that happened. Of a block that `isKept`, it can still get the end of a query. */
export function answerQueriesOf(
  session: QueryAnswers &
    Pick<ConnectPanePtySession, 'unwrittenOutput' | 'respondToDiscardedPixelSizeQueries'>,
  chunk: { data: string } & Pick<PtyDataMeta, 'seq' | 'rawLength' | 'heldBefore'>,
  answered: AnsweredQueries = 'all',
  isKept = false
): void {
  const { data, seq, rawLength = data.length, heldBefore = '' } = chunk
  if (!answered) {
    return
  }
  if (seq === undefined) {
    if (answered === 'all') {
      session.salvageRendererQueriesFromDiscardedRestoreData(data)
    } else {
      session.respondToDiscardedPixelSizeQueries(data, true)
    }
    return
  }
  const startSeq = seq - rawLength
  const queries = session.unwrittenOutput.takeQueries(
    seq,
    startSeq,
    (query) =>
      (answered === 'all' || isAnsweredByPane(query.data)) &&
      (!isKept || query.startSeq >= startSeq - heldBefore.length)
  )
  answerQueries(session, queries)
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
