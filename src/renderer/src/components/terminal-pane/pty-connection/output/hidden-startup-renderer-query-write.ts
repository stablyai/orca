import { retainsHiddenGraphics } from './hidden-graphics-delivery'
import { parseTerminalOscColorQuery } from '#shared/terminal/protocol/queries/terminal-osc-color-reply'
import {
  HIDDEN_STARTUP_RENDERER_QUERY_PENDING_CHARS,
  extractHiddenStartupRendererQueryData,
  findCsiFinalByteIndex,
  isPrimaryDeviceAttributesQuerySequence,
  isStatefulRendererReplyCsiQuery,
  isStatelessRendererReplyCsiQuery,
  containsStatefulRendererQuery
} from '#shared/terminal/protocol/queries/terminal-reply-query-extraction'
import type { PtyDataMeta } from '../../pty-transport/delivery/pty-dispatcher'
import {
  DEFAULT_DA1_RESPONSE,
  replyTerminalPixelSizeQuery,
  sendTerminalOscColorQueryReplies
} from '../../emulation/terminal-capability-replies'
import { recordHiddenRendererSkip } from '../instrumentation/e2e-terminal-pty-harness'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { HiddenRestoreProgress, PaneSessionBase } from '../pane-session-field-groups'

const MAX_DISCARDED_BACKLOG_QUERY_CHARS = 4096
// Queries saved from discarded output may meet a string xterm still has open: ESC would complete it, a cut-off clipboard copy included.
const CANCEL_OPEN_ESCAPE = '\x18'

export function collectDiscardedBacklogQueries(
  chunks: readonly { data: string }[],
  startIndex: number
): string {
  let queries = ''
  let pending = ''
  for (let index = startIndex; index < chunks.length; index++) {
    const {
      statelessQueryData,
      statefulQueryData,
      oscColorQueryData,
      pending: tail
    } = extractHiddenStartupRendererQueryData(chunks[index].data, pending)
    pending = tail
    queries += statelessQueryData + statefulQueryData + oscColorQueryData
    if (queries.length >= MAX_DISCARDED_BACKLOG_QUERY_CHARS) {
      return queries.slice(0, MAX_DISCARDED_BACKLOG_QUERY_CHARS)
    }
  }
  return queries
}

export function salvageDiscardedDeliveryQueries(
  session: Pick<
    ConnectPanePtySession,
    'skippedQueryCarry' | 'salvageRendererQueriesFromDiscardedRestoreData'
  >,
  ptyId: string | null,
  data: string,
  meta?: PtyDataMeta
): void {
  const previous = session.skippedQueryCarry
  const seq = meta?.seq
  const startSeq = seq === undefined ? undefined : seq - (meta?.rawLength ?? data.length)
  const pending =
    previous?.ptyId === ptyId && startSeq !== undefined && previous.endSeq === startSeq
      ? previous.pending
      : ''
  const tail = session.salvageRendererQueriesFromDiscardedRestoreData(data, pending)
  session.skippedQueryCarry = ptyId && tail ? { ptyId, endSeq: seq, pending: tail } : null
}

export type HiddenStartupRendererQueryWrite = {
  hiddenStartupRendererQueryPending: string
  takeHiddenStartupRendererQueryPendingForForeground: (data: string) => {
    statelessQueryData: string
    statefulQueryData: string
    oscColorQueryData: string
    remainingData: string
    consumedCurrentChars: number
  }
  metaAfterConsumingCurrentChars: (
    meta: PtyDataMeta | undefined,
    consumedCurrentChars: number
  ) => PtyDataMeta | undefined
  skipHiddenRendererOutput: (data: string) => void
  salvageRendererQueriesFromDiscardedRestoreData: (data: string, pending?: string) => string
  shouldSkipHiddenRendererOutput: (foreground: boolean, data: string) => boolean
  writeHiddenStartupRendererQueries: (data: string) => void
}

/** Hidden-pane startup renderer query extraction, output skipping, and salvage from discarded restore data. */
export function bindHiddenStartupRendererQueryWrite(
  session: HiddenRendererQueryAdmissionSession & HiddenRestoreProgress
): void {
  session.takeHiddenStartupRendererQueryPendingForForeground = function (data: string): {
    statelessQueryData: string
    statefulQueryData: string
    oscColorQueryData: string
    remainingData: string
    consumedCurrentChars: number
  } {
    const pending = session.hiddenStartupRendererQueryPending
    session.hiddenStartupRendererQueryPending = ''
    if (!pending) {
      return {
        statelessQueryData: '',
        statefulQueryData: '',
        oscColorQueryData: '',
        remainingData: data,
        consumedCurrentChars: 0
      }
    }

    const input = pending + data
    let statelessQueryData = ''
    let statefulQueryData = ''
    let oscColorQueryData = ''
    let consumedInputChars = pending.length
    let nextPending = ''
    if (input.startsWith('\x1b[')) {
      const finalByteIndex = findCsiFinalByteIndex(input, 2)
      if (finalByteIndex === -1) {
        nextPending = input.slice(0, HIDDEN_STARTUP_RENDERER_QUERY_PENDING_CHARS)
        consumedInputChars = input.length
      } else {
        const sequence = input.slice(0, finalByteIndex + 1)
        if (isStatelessRendererReplyCsiQuery(sequence)) {
          statelessQueryData = sequence
        } else if (isStatefulRendererReplyCsiQuery(sequence)) {
          statefulQueryData = sequence
        }
        consumedInputChars = finalByteIndex + 1
      }
    } else if (input.startsWith('\x1b]')) {
      const query = parseTerminalOscColorQuery(input, 0)
      if (query.kind === 'partial') {
        nextPending = input.slice(0, HIDDEN_STARTUP_RENDERER_QUERY_PENDING_CHARS)
        consumedInputChars = input.length
      } else if (query.kind === 'match') {
        oscColorQueryData = input.slice(0, query.endIndex)
        consumedInputChars = query.endIndex
      } else {
        consumedInputChars = pending.length
      }
    } else if (input.length === 1) {
      nextPending = input
      consumedInputChars = input.length
    } else {
      consumedInputChars = pending.length
    }

    session.hiddenStartupRendererQueryPending = nextPending
    const consumedCurrentChars = Math.max(0, consumedInputChars - pending.length)
    return {
      statelessQueryData,
      statefulQueryData,
      oscColorQueryData,
      remainingData: data.slice(consumedCurrentChars),
      consumedCurrentChars
    }
  }

  session.metaAfterConsumingCurrentChars = function (
    meta: PtyDataMeta | undefined,
    consumedCurrentChars: number
  ): PtyDataMeta | undefined {
    if (consumedCurrentChars === 0 || typeof meta?.rawLength !== 'number') {
      return meta
    }
    return {
      ...meta,
      rawLength: Math.max(0, meta.rawLength - consumedCurrentChars)
    }
  }

  session.skipHiddenRendererOutput = function (data: string): void {
    session.writeHiddenStartupRendererQueries(data)
    session.markHiddenOutputRestoreNeeded()
    session.hiddenRendererStateDirty = true
    if (session.hiddenRestore.inFlight) {
      session.hiddenRestore.requireFreshSnapshot()
    }
    recordHiddenRendererSkip(data.length)
  }

  // Why: discarding flood bytes must not swallow terminal queries (a lost DSR/CPR hangs the program); the snapshot repaint owns the content, so synthesize replies via the immediate input path, not xterm replay.
  session.salvageRendererQueriesFromDiscardedRestoreData = function (
    data: string,
    pending = ''
  ): string {
    if (!data || (!pending && !data.includes('\x1b'))) {
      return pending
    }
    const extracted = extractHiddenStartupRendererQueryData(data, pending)
    if (extracted.oscColorQueryData && session.shouldAnswerPaneOscColorQueries()) {
      sendTerminalOscColorQueryReplies(
        extracted.oscColorQueryData,
        session.pane.terminal,
        session.sendDesktopQueryReplyImmediate
      )
    }
    let unansweredQueryData = ''
    for (const sequence of splitCsiSequences(
      extracted.statefulQueryData + extracted.statelessQueryData
    )) {
      if (sequence === '\x1b[6n') {
        // CPR from the live buffer; may be mid-repaint stale, but in a drop scenario liveness (unblock the reader) is the contract, not accuracy.
        const buffer = session.pane.terminal.buffer.active
        const row = Math.min(buffer.cursorY + 1, session.pane.terminal.rows)
        const col = Math.min(buffer.cursorX + 1, session.pane.terminal.cols)
        session.sendDesktopQueryReplyImmediate(`\x1b[${row};${col}R`)
      } else if (isPrimaryDeviceAttributesQuerySequence(sequence)) {
        session.sendDesktopQueryReplyImmediate(DEFAULT_DA1_RESPONSE)
      } else if (
        !replyTerminalPixelSizeQuery(
          session.pane.terminal,
          session.sendDesktopQueryReplyImmediate,
          sequence
        )
      ) {
        unansweredQueryData += sequence
      }
    }
    if (unansweredQueryData) {
      // Best-effort for rarer queries (DECRQM, DA2, XTVERSION): replay into xterm so its handlers answer when no replay is active.
      session.writePtyOutputToXterm(CANCEL_OPEN_ESCAPE + unansweredQueryData, true, {
        hiddenStartupRendererQuery: true
      })
    }
    return extracted.pending
  }

  function splitCsiSequences(queryData: string): string[] {
    const sequences: string[] = []
    let offset = queryData.indexOf('\x1b[')
    while (offset !== -1) {
      const finalByteIndex = findCsiFinalByteIndex(queryData, offset + 2)
      if (finalByteIndex === -1) {
        break
      }
      sequences.push(queryData.slice(offset, finalByteIndex + 1))
      offset = queryData.indexOf('\x1b[', finalByteIndex + 1)
    }
    return sequences
  }
}

type HiddenRendererQueryAdmissionSession = PaneSessionBase &
  HiddenStartupRendererQueryWrite &
  Pick<
    ConnectPanePtySession,
    | 'shouldSnapshotHiddenCodexOutput'
    | 'remoteOutputGatedPtyId'
    | 'canUseHiddenOutputSnapshot'
    | 'hiddenRendererStateDirty'
    | 'shouldAnswerPaneOscColorQueries'
    | 'sendDesktopQueryReplyImmediate'
    | 'writePtyOutputToXterm'
  >

export function bindHiddenRendererQueryAdmission(
  session: HiddenRendererQueryAdmissionSession
): void {
  session.shouldSkipHiddenRendererOutput = function (foreground: boolean, data: string): boolean {
    const ptyId = session.transport.getPtyId()
    if (
      foreground ||
      retainsHiddenGraphics(session.transport, ptyId) ||
      (!session.shouldSnapshotHiddenCodexOutput && session.remoteOutputGatedPtyId !== ptyId) ||
      !session.canUseHiddenOutputSnapshot(ptyId)
    ) {
      return false
    }
    // Why: CPR/DECRQM replies depend on ordered state; keep a clean stateful-query chunk live, but after skipped bytes avoid stale replies.
    return session.hiddenRendererStateDirty || !containsStatefulRendererQuery(data)
  }

  session.writeHiddenStartupRendererQueries = function (data: string): void {
    const extracted = extractHiddenStartupRendererQueryData(
      data,
      session.hiddenStartupRendererQueryPending
    )
    session.hiddenStartupRendererQueryPending = extracted.pending
    if (extracted.oscColorQueryData && session.shouldAnswerPaneOscColorQueries()) {
      // Why: Codex's startup palette probe has a 100ms budget; answer hidden color queries immediately so scheduling/remote-input debounce (#7329) can't miss it.
      sendTerminalOscColorQueryReplies(
        extracted.oscColorQueryData,
        session.pane.terminal,
        session.sendDesktopQueryReplyImmediate
      )
    }
    if (extracted.statelessQueryData) {
      session.writePtyOutputToXterm(CANCEL_OPEN_ESCAPE + extracted.statelessQueryData, false, {
        hiddenStartupRendererQuery: true
      })
    }
    // Stateful hidden queries need ordered terminal state; if the hidden xterm is dirty, skip rather than send stale CPR/DECRQM.
  }
}
