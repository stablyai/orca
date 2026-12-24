/** One fact consumer per local-main/SSH PTY, mounted or parked. Never-consumed PTYs drop attention facts; recently unregistered consumers alone open a bounded handoff buffer. */
import type { AgentIdleEdgeMeta } from '../../../../../../shared/terminal/output/terminal-output-side-effects'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type {
  AgentType,
  ParsedAgentStatusPayload
} from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { TerminalGitHubPRLink } from '../../../../../../shared/terminal/links/terminal-github-pr-link-detector'
import type {
  TerminalSideEffectBatch,
  TerminalSideEffectFact
} from '../../../../../../shared/terminal/output/terminal-side-effect-facts'
import {
  flushBatchedRuntimePaneTitleWrites,
  runWithBatchedRuntimePaneTitleWrites
} from '@/store/terminals/tabs/presentation/runtime-pane-title-batch-scope'
import {
  bufferSideEffectHandoffBatch,
  openSideEffectHandoffBuffer,
  takeSideEffectHandoffBatches
} from './terminal-side-effect-handoff-buffer'
import { createTerminalSideEffectBurstQueue } from './terminal-side-effect-burst-queue'
import {
  canCoalescePendingTitle,
  type PendingConsumerTitle,
  type TitleSideEffectFact
} from './terminal-side-effect-title-coalescing'

// Cache the blocking persisted-switch read at startup, never per pane bind.
let persistedAuthorityFlagCache: boolean | null | undefined

function readPersistedSideEffectAuthorityFlagSync(): boolean | null {
  if (persistedAuthorityFlagCache === undefined) {
    try {
      const getSync = (globalThis as { window?: Window }).window?.api?.settings?.getSync
      persistedAuthorityFlagCache =
        typeof getSync === 'function' ? (getSync()?.terminalMainSideEffectAuthority ?? null) : null
    } catch {
      persistedAuthorityFlagCache = null
    }
  }
  return persistedAuthorityFlagCache
}

/** Main owns non-remote-runtime facts when enabled; choose once at creation to avoid racing byte/fact consumers. */
export function isMainTerminalSideEffectAuthorityForPty(args: {
  settings: Pick<GlobalSettings, 'terminalMainSideEffectAuthority'> | null
  /** Remote-runtime owner environment; null means bytes transit local main. */
  runtimeEnvironmentId: string | null
}): boolean {
  if (args.runtimeEnvironmentId !== null) {
    return false
  }
  if (args.settings !== null) {
    return args.settings.terminalMainSideEffectAuthority !== false
  }
  // Pre-hydration bindings must honor the persisted switch because authority is never revisited; web/test APIs lacking sync read retain default-on behavior.
  return readPersistedSideEffectAuthorityFlagSync() !== false
}

export type TerminalSideEffectFactConsumerCallbacks = {
  onAgentStatus?: (payload: ParsedAgentStatusPayload) => void
  /** Main’s staleWorkingTitleClear facts clear title/cache only, never completion or unread attention. */
  onTitleChange?: (
    normalizedTitle: string,
    rawTitle: string,
    meta?: { staleWorkingTitleClear?: boolean }
  ) => void
  onBell?: () => void
  onAgentBecameIdle?: (title: string, meta?: AgentIdleEdgeMeta) => void
  onAgentBecameWorking?: () => void
  onAgentExited?: () => void
  /** OSC 133;D — same policy hook the byte-mode commandLifecycle drove
   *  (stale agent-status row drop + interrupt-inference coordination). */
  onCommandFinished?: (bestEffortExitCode: number | null) => void
  onPrLink?: (link: TerminalGitHubPRLink) => void
  /** Command Code output scrape (no hooks): working seeds the status row;
   *  done is settle-checked by the pane policy before completing the turn. */
  onCommandCodeWorking?: (prompt: string) => void
  onCommandCodeDone?: (prompt: string) => void
  /** Record live mode-2031 subscriptions for hidden-view theme pushes; this fact does not answer queries. */
  onMode2031Subscribe?: () => void
  /** DECSET 2031 withdrawal observed by main's tracker. Clears the pane's
   *  subscription registry so later theme flips stop pushing CSI 997. */
  onMode2031Unsubscribe?: () => void
  /** Main saw the subscribing program leave the foreground; visible or gated, the pane drops the subscription. */
  onMode2031Retired?: () => void
  /** The (re)attach snapshot reports a standing subscription the pane's registry lost; never a
   *  new subscribe, so the pane may owe the program a catch-up report. */
  onMode2031Restore?: () => void
  /** The host saw the tracked foreground agent exit, which may print nothing. */
  onForegroundChanged?: () => void
  onRuntimeInput?: () => void
}

type ConsumerEntry = {
  callbacks: TerminalSideEffectFactConsumerCallbacks
  getOwnerAgentType?: () => AgentType | undefined
  /** Last applied live-title sequence; snapshots at/before it cannot regress title state. */
  lastLiveTitleSeq: number | null
  /** A live 2031 fact reached this registration, so the slower snapshot's state is older. */
  liveMode2031FactSeen: boolean
}

const consumersByPtyId = new Map<string, ConsumerEntry>()
let channelUnsubscribe: (() => void) | null = null

function applyLiveNonTitleFact(
  entry: ConsumerEntry,
  fact: Exclude<TerminalSideEffectFact, TitleSideEffectFact>
): void {
  switch (fact.kind) {
    case 'agent-status':
      entry.callbacks.onAgentStatus?.(fact.payload)
      return
    case 'bell':
      entry.callbacks.onBell?.()
      return
    case 'agent-working':
      entry.callbacks.onAgentBecameWorking?.()
      return
    case 'agent-idle':
      entry.callbacks.onAgentBecameIdle?.(fact.title, {
        ...(fact.status ? { status: fact.status } : {}),
        ...(fact.staleWorkingTitleClear ? { staleWorkingTitleClear: true } : {})
      })
      return
    case 'agent-exited':
      entry.callbacks.onAgentExited?.()
      return
    case 'command-finished':
      entry.callbacks.onCommandFinished?.(fact.exitCode)
      return
    case 'pr-link':
      entry.callbacks.onPrLink?.(fact.link)
      return
    case 'command-code-working':
      entry.callbacks.onCommandCodeWorking?.(fact.prompt)
      return
    case 'command-code-done':
      entry.callbacks.onCommandCodeDone?.(fact.prompt)
      return
    case '2031-subscribe':
      entry.liveMode2031FactSeen = true
      entry.callbacks.onMode2031Subscribe?.()
      return
    case '2031-unsubscribe':
      entry.liveMode2031FactSeen = true
      entry.callbacks.onMode2031Unsubscribe?.()
      return
    case '2031-retired':
      entry.callbacks.onMode2031Retired?.()
      return
    case 'foreground-changed':
      // Runtime input is input: a command pane paces it on its slow re-check, like typed input.
      if (fact.input === true && entry.callbacks.onRuntimeInput) {
        entry.callbacks.onRuntimeInput()
        return
      }
      entry.callbacks.onForegroundChanged?.()
  }
}

function deliverPendingTitle(entry: ConsumerEntry, pending: PendingConsumerTitle): void {
  entry.callbacks.onTitleChange?.(
    pending.fact.normalizedTitle,
    pending.fact.rawTitle,
    !pending.replay && pending.fact.staleWorkingTitleClear
      ? { staleWorkingTitleClear: true }
      : undefined
  )
}

function applyBatches(
  batches: readonly TerminalSideEffectBatch[],
  resolveConsumer: (batch: TerminalSideEffectBatch) => ConsumerEntry | null
): void {
  if (batches.length === 0) {
    return
  }
  runWithBatchedRuntimePaneTitleWrites(() => {
    const pendingTitleByConsumer = new Map<ConsumerEntry, PendingConsumerTitle>()
    const flushConsumerTitle = (entry: ConsumerEntry): void => {
      const pending = pendingTitleByConsumer.get(entry)
      if (!pending) {
        return
      }
      pendingTitleByConsumer.delete(entry)
      deliverPendingTitle(entry, pending)
    }
    const queueConsumerTitle = (entry: ConsumerEntry, next: PendingConsumerTitle): void => {
      const prev = pendingTitleByConsumer.get(entry)
      if (prev && !canCoalescePendingTitle(prev, next, entry.getOwnerAgentType?.())) {
        flushConsumerTitle(entry)
      }
      pendingTitleByConsumer.set(entry, next)
    }

    for (const batch of batches) {
      const entry = resolveConsumer(batch)
      if (!entry) {
        continue
      }
      if (batch.replay) {
        if (batch.mode2031Subscribed && !entry.liveMode2031FactSeen) {
          entry.callbacks.onMode2031Restore?.()
        }
        // Replay restores only titles, never historical attention; reject titles older than the latest live sequence.
        if (entry.lastLiveTitleSeq !== null && batch.seq <= entry.lastLiveTitleSeq) {
          continue
        }
        for (const fact of batch.facts) {
          if (fact.kind === 'title') {
            pendingTitleByConsumer.set(entry, { fact, replay: true })
          }
        }
        continue
      }
      for (const fact of batch.facts) {
        if (fact.kind === 'title') {
          entry.lastLiveTitleSeq = batch.seq
          queueConsumerTitle(entry, { fact, replay: false })
          continue
        }
        // Flush this pane's latest title and any queued store title writes before a non-title fact runs.
        if (pendingTitleByConsumer.has(entry)) {
          flushConsumerTitle(entry)
        }
        flushBatchedRuntimePaneTitleWrites()
        applyLiveNonTitleFact(entry, fact)
      }
    }

    for (const entry of Array.from(pendingTitleByConsumer.keys())) {
      flushConsumerTitle(entry)
    }
  })
}

function applyBatchToConsumer(entry: ConsumerEntry, batch: TerminalSideEffectBatch): void {
  applyBatches([batch], () => entry)
}

function drainHandoffFactBuffer(ptyId: string, entry: ConsumerEntry): void {
  const batches = takeSideEffectHandoffBatches(ptyId)
  if (!batches) {
    return
  }
  applyBatches(batches, () => entry)
}

export function dispatchTerminalSideEffectBatches(
  batches: readonly TerminalSideEffectBatch[]
): void {
  applyBatches(batches, (batch) => {
    const entry = consumersByPtyId.get(batch.ptyId)
    if (!entry) {
      bufferSideEffectHandoffBatch(batch)
      return null
    }
    return entry
  })
}

export function dispatchTerminalSideEffectBatch(batch: TerminalSideEffectBatch): void {
  dispatchTerminalSideEffectBatches([batch])
}

const ipcBurstQueue = createTerminalSideEffectBurstQueue(dispatchTerminalSideEffectBatches)

export function flushPendingTerminalSideEffectBatches(): void {
  ipcBurstQueue.flush()
}

export function enqueueTerminalSideEffectBatch(batch: TerminalSideEffectBatch): void {
  ipcBurstQueue.enqueue(batch)
}

function ensureSideEffectChannelSubscription(): void {
  if (channelUnsubscribe !== null) {
    return
  }
  // Web/test surfaces lacking preload must degrade to no channel rather than throw.
  const onSideEffect = (globalThis as { window?: Window }).window?.api?.pty?.onSideEffect
  if (typeof onSideEffect !== 'function') {
    return
  }
  channelUnsubscribe = onSideEffect(enqueueTerminalSideEffectBatch)
}

export type TerminalSideEffectFactConsumerOptions = {
  ptyId: string
  callbacks: TerminalSideEffectFactConsumerCallbacks
  /** Owner agent for provider-specific title classification (Pi/Grok/Hermes/jcode) during coalescing. */
  getOwnerAgentType?: () => AgentType | undefined
  /** Request title-only replay instead of eager-byte parsing; only cold-start watchers need it because ordinary parks retain current titles. */
  restoreTitleOnRegister?: boolean
}

/** Replace stale registrations so one PTY never double-fires bell/completion policy. */
export function registerTerminalSideEffectFactConsumer(
  options: TerminalSideEffectFactConsumerOptions
): (unregisterOptions?: { deferFlush?: boolean }) => void {
  ensureSideEffectChannelSubscription()
  // Flush queued live titles before swapping consumers so ordering and lastLiveTitleSeq stay exact.
  flushPendingTerminalSideEffectBatches()
  const entry: ConsumerEntry = {
    callbacks: options.callbacks,
    getOwnerAgentType: options.getOwnerAgentType,
    lastLiveTitleSeq: null,
    liveMode2031FactSeen: false
  }
  consumersByPtyId.set(options.ptyId, entry)
  // Why before the snapshot request: draining live facts sets lastLiveTitleSeq, so the async title replay is correctly dropped as stale.
  drainHandoffFactBuffer(options.ptyId, entry)
  // Handoff facts predate the snapshot requested below, so they cannot outdate its 2031 state.
  entry.liveMode2031FactSeen = false

  if (options.restoreTitleOnRegister) {
    const getSnapshot = (globalThis as { window?: Window }).window?.api?.pty?.getSideEffectSnapshot
    if (typeof getSnapshot === 'function') {
      void getSnapshot(options.ptyId)
        .then((batch) => {
          // Slow replay applies only while this registration remains current.
          if (batch && consumersByPtyId.get(options.ptyId) === entry) {
            applyBatchToConsumer(entry, { ...batch, replay: true })
          }
        })
        .catch(() => {})
    }
  }

  return (unregisterOptions) => {
    if (!unregisterOptions?.deferFlush) {
      flushPendingTerminalSideEffectBatches()
    }
    if (consumersByPtyId.get(options.ptyId) === entry) {
      consumersByPtyId.delete(options.ptyId)
      // Why: the pane that replaces this consumer registers only after its async reattach resolves; hold facts across that handoff.
      openSideEffectHandoffBuffer(options.ptyId)
    }
  }
}
