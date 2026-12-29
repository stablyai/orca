import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { splitFreebuffScreenUpdates } from '#shared/agent-status/output/freebuff-screen-status'
import { observeFreebuffTerminalStatus } from './freebuff-terminal-status'
import type { PreScannedHeadlessTerminalChunk } from './pty-chunk-osc-title-prescan'
import {
  observeCodexCapacityTerminalStatus,
  observeCodexReconnectFailure
} from './codex-notice-terminal-status'
import type { TrustDialogStatusObserver } from './trust-dialog-status-observer'
import { advancePartialEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { TerminalAgentStatusPublisher } from './terminal-derived-agent-facts'
import type { HeadlessTerminalModels } from './headless-terminal-models'

export type HeadlessTerminalLiveOutputHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getSpawnCommand(ptyId: string): string | undefined
  readStatusRow(ptyId: string, pty: RuntimePtyWorktreeRecord): AgentStatusIpcPayload | undefined
  /** Only this runtime can settle its own dispatches, even for a remote agent. */
  settleLostAgentSession(ptyId: string): void
  publishStatus(ptyId: string, chunk: Parameters<TerminalAgentStatusPublisher['publish']>[1]): void
}

/** Writes live PTY bytes into the headless model in order and reports the agent states only its screen shows. */
export class HeadlessTerminalLiveOutput {
  constructor(
    private readonly host: HeadlessTerminalLiveOutputHost,
    private readonly models: HeadlessTerminalModels,
    private readonly trustDialogStatus: TrustDialogStatusObserver
  ) {}

  track(
    ptyId: string,
    data: string,
    outputSequence: number,
    forwardQueryReplies = false,
    preScanned?: PreScannedHeadlessTerminalChunk,
    sequenceChars = data.length
  ): void {
    const state = this.models.getOrCreate(ptyId)
    const outputObservedAt = Date.now()
    const completion = state.writeChain.then(async () => {
      let unseeded = data
      if (state.providerSeedSeq !== undefined) {
        const unseededChars = outputSequence - state.providerSeedSeq
        if (unseededChars <= 0) {
          return
        }
        state.providerSeedSeq = undefined
        // The daemon joins output into batches, so one chunk can hold both sides of the snapshot's end.
        if (unseededChars < sequenceChars && sequenceChars === data.length) {
          unseeded = data.slice(-unseededChars)
        }
      }
      // Capture reply ownership at ingestion, then scan inside the chain so live bytes and seeds retain total order.
      state.ownership.scan(unseeded)
      if (state.rendererSeedSeq !== undefined) {
        if (outputSequence <= state.rendererSeedSeq) {
          state.rendererSeedEscapeTail = advancePartialEscapeTail(
            state.rendererSeedEscapeTail ?? '',
            data
          )
          if (!state.emulator.hasWriteGap) {
            state.outputSequence = outputSequence
          }
          return
        }
        const escapeTail = state.rendererSeedEscapeTail
        state.rendererSeedSeq = undefined
        state.rendererSeedEscapeTail = undefined
        if (escapeTail) {
          await state.emulator.write(escapeTail)
        }
      }
      const chunks = splitFreebuffScreenUpdates(unseeded, state.emulator.partialEscapeTailAnsi)
      const isWholeChunk = chunks.length === 1 && chunks[0] === data
      const wholeWriteOpts = isWholeChunk
        ? {
            forwardQueryReplies,
            preScannedEscapeTail: preScanned?.escapeTail,
            preScannedOscTitle: preScanned?.oscTitle
          }
        : { forwardQueryReplies }
      for (const chunk of chunks) {
        await state.emulator.write(chunk, wholeWriteOpts)
        try {
          const pty = this.host.getPty(ptyId)
          if (!pty || this.models.live.get(ptyId) !== state || state.emulator.hasWriteGap) {
            continue
          }
          const command = this.host.getSpawnCommand(ptyId)
          const readStatus = () => this.host.readStatusRow(ptyId, pty)
          // Remote hosts report status themselves, but only this runtime can settle its own dispatches.
          if (
            observeCodexReconnectFailure(
              state.emulator,
              chunk,
              command,
              pty.launchAgent,
              readStatus
            )
          ) {
            this.host.settleLostAgentSession(ptyId)
          }
          if (!pty.connectionId) {
            this.trustDialogStatus.observe(ptyId, state.emulator, chunk)
            const payload =
              observeCodexCapacityTerminalStatus(
                state.emulator,
                chunk,
                command,
                pty.launchAgent,
                readStatus,
                outputObservedAt
              ) ??
              observeFreebuffTerminalStatus(
                state.emulator,
                chunk,
                command,
                pty.launchAgent,
                isWholeChunk && preScanned?.oscTitle?.completeInChunk
                  ? preScanned.oscTitle.title
                  : undefined
              )
            if (payload) {
              pty.lastExplicitAgentStatus = {
                state: payload.state,
                updatedAt: Date.now(),
                sessionBoundary: payload.sessionBoundary
              }
              this.host.publishStatus(ptyId, {
                cleanData: '',
                payloads: [payload],
                lastPayloadCleanOffset: null
              })
            }
          }
        } catch {
          // A status observer cannot interrupt later chunks from this PTY write.
        }
      }
      if (!state.emulator.hasWriteGap) {
        state.outputSequence = outputSequence
      }
    })
    state.writeChain = completion.catch(() => {})
  }

  /** Answer stateless queries a sole remote view owned at ingestion but will never receive. */
  answerYieldedQueries(ptyId: string, statelessQueryData: string): void {
    const state = this.models.live.get(ptyId)
    if (!state) {
      return
    }
    state.writeChain = state.writeChain
      .then(async () => {
        // Why drop, not retry: injecting mid-escape corrupts live parsing, and a deferred reply risks arriving after the query timed out.
        if (state.emulator.partialEscapeTailAnsi === '') {
          await state.emulator.write(statelessQueryData, { forwardQueryReplies: true })
        }
      })
      .catch(() => {})
  }
}
