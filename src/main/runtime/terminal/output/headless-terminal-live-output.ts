import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { splitFreebuffScreenUpdates } from '#shared/agent-status/output/freebuff-screen-status'
import {
  isHeadlessEmulatorLoaded,
  loadHeadlessEmulator
} from '../../../daemon/emulation/headless-emulator-loader'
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
import { isNativeWindowsConptyPty } from './terminal-model-query-authority'

/* oxlint-disable no-control-regex -- terminal escape sequences contain ESC/C1 controls by definition */
const QUERY_CSI_RE = /(?:\x1b\[|\x9b)[0-9:;?=>!$ ]*[cnpqtu]/
const QUERY_OR_COLOR_OSC_RE =
  /(?:\x1b\]|\x9d)(?:0*(?:4|1[012]|104|11[012])(?:;|\x07|\x1b\\|\x9c|$)|[^\x07\x1b\x9c]*\?)/
const DCS_OR_KITTY_RE = /\x1b(?:P|_G)|\x90/
const ALT_SCREEN_ENTER_RE = /(?:\x1b\[|\x9b)\?(?:47|1047|1049)h/
const SCROLL_REGION_CSI_RE = /(?:\x1b\[|\x9b)[0-9;]*r/
/* oxlint-enable no-control-regex */
const TRUST_DIALOG_KEYWORD_RE = /trust|confirm|continue|skip|reject/i
const MAX_PENDING_LOAD_CHUNKS = 64

function chunkNeedsMainEmulator(
  data: string,
  escapeTail: string | undefined,
  forwardQueryReplies: boolean
): boolean {
  const input = escapeTail ? escapeTail + data : data
  if (
    ALT_SCREEN_ENTER_RE.test(input) ||
    SCROLL_REGION_CSI_RE.test(input) ||
    DCS_OR_KITTY_RE.test(input) ||
    QUERY_OR_COLOR_OSC_RE.test(input) ||
    TRUST_DIALOG_KEYWORD_RE.test(data)
  ) {
    return true
  }
  return forwardQueryReplies && QUERY_CSI_RE.test(input)
}

type PendingTrackChunk = {
  data: string
  outputSequence: number
  forwardQueryReplies: boolean
  preScanned?: PreScannedHeadlessTerminalChunk
}

type PendingEmulatorLoad = {
  queue: PendingTrackChunk[]
  exited: boolean
  ready: Promise<void>
}

type HeadlessTerminalLiveOutputHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getSpawnCommand(ptyId: string): string | undefined
  readStatusRow(ptyId: string, pty: RuntimePtyWorktreeRecord): AgentStatusIpcPayload | undefined
  providerOwnsScrollback(ptyId: string): boolean
  preferProviderSnapshot(ptyId: string): void
  hydrateFromRenderer(ptyId: string): void
  noteDaemonEmulatorActivity(): void
  onPendingLoadExited(ptyId: string): void
  /** Only this runtime can settle its own dispatches, even for a remote agent. */
  settleLostAgentSession(ptyId: string): void
  publishStatus(ptyId: string, chunk: Parameters<TerminalAgentStatusPublisher['publish']>[1]): void
}

/** Writes live PTY bytes into the headless model in order and reports the agent states only its screen shows. */
export class HeadlessTerminalLiveOutput {
  private readonly pendingLoads = new Map<string, PendingEmulatorLoad>()
  private readonly exitingPendingLoads = new Map<string, Promise<void>>()

  constructor(
    private readonly host: HeadlessTerminalLiveOutputHost,
    private readonly models: HeadlessTerminalModels,
    private readonly trustDialogStatus: TrustDialogStatusObserver
  ) {}

  forgetPending(ptyId: string): void {
    this.pendingLoads.delete(ptyId)
  }

  markExitedWhilePending(ptyId: string): boolean {
    const entry = this.pendingLoads.get(ptyId)
    if (!entry) {
      return false
    }
    entry.exited = true
    this.pendingLoads.delete(ptyId)
    this.exitingPendingLoads.set(ptyId, entry.ready)
    return true
  }

  async waitForPendingLoad(ptyId: string): Promise<void> {
    const pending = this.pendingLoads.get(ptyId)?.ready ?? this.exitingPendingLoads.get(ptyId)
    if (pending) {
      await pending
    }
  }

  track(
    ptyId: string,
    data: string,
    outputSequence: number,
    forwardQueryReplies = false,
    preScanned?: PreScannedHeadlessTerminalChunk
  ): void {
    const existing = this.models.live.get(ptyId)
    if (!existing && this.host.providerOwnsScrollback(ptyId)) {
      const pending = this.pendingLoads.get(ptyId)
      if (pending) {
        if (pending.queue.length < MAX_PENDING_LOAD_CHUNKS) {
          pending.queue.push({ data, outputSequence, forwardQueryReplies, preScanned })
        }
        return
      }
      const pty = this.host.getPty(ptyId)
      const needsModel =
        isNativeWindowsConptyPty(ptyId) ||
        Boolean(pty?.launchAgent || this.host.getSpawnCommand(ptyId)) ||
        Boolean(pty && this.host.readStatusRow(ptyId, pty)) ||
        chunkNeedsMainEmulator(data, preScanned?.escapeTail?.before, forwardQueryReplies)
      if (!needsModel) {
        // The owning daemon holds the authoritative screen; avoid allocating a duplicate Main emulator for plain shells.
        this.host.preferProviderSnapshot(ptyId)
        return
      }
      if (!isHeadlessEmulatorLoaded()) {
        const entry: PendingEmulatorLoad = {
          queue: [{ data, outputSequence, forwardQueryReplies, preScanned }],
          exited: false,
          ready: Promise.resolve()
        }
        entry.ready = loadHeadlessEmulator()
          .then(() => {
            const stillLive = this.pendingLoads.get(ptyId) === entry
            if (!stillLive && !entry.exited) {
              return
            }
            if (stillLive) {
              this.pendingLoads.delete(ptyId)
            }
            for (const item of entry.queue) {
              this.trackLoaded(
                ptyId,
                item.data,
                item.outputSequence,
                item.forwardQueryReplies,
                item.preScanned
              )
            }
            if (entry.exited) {
              this.exitingPendingLoads.delete(ptyId)
              this.host.onPendingLoadExited(ptyId)
            }
          })
          .catch(() => {
            if (this.pendingLoads.get(ptyId) === entry) {
              this.pendingLoads.delete(ptyId)
              this.host.preferProviderSnapshot(ptyId)
            }
            if (entry.exited) {
              this.exitingPendingLoads.delete(ptyId)
            }
          })
        this.pendingLoads.set(ptyId, entry)
        return
      }
    }
    this.trackLoaded(ptyId, data, outputSequence, forwardQueryReplies, preScanned)
  }

  private trackLoaded(
    ptyId: string,
    data: string,
    outputSequence: number,
    forwardQueryReplies: boolean,
    preScanned?: PreScannedHeadlessTerminalChunk
  ): void {
    // Before the live bytes, which a late seed would overwrite.
    this.host.hydrateFromRenderer(ptyId)
    const state = this.models.getOrCreate(ptyId)
    const outputObservedAt = Date.now()
    state.lastOutputAt = outputObservedAt
    if (state.providerOwnsScrollback) {
      this.host.noteDaemonEmulatorActivity()
    }
    const completion = state.writeChain.then(async () => {
      // Capture reply ownership at ingestion, then scan inside the chain so live bytes and seeds retain total order.
      state.ownership.scan(data)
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
      const chunks = splitFreebuffScreenUpdates(data, state.emulator.partialEscapeTailAnsi)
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
