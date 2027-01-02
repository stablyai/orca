import type { OrchestrationDb } from '../../db/orchestration-db'
import type { OrchestrationMailboxDeliveryTarget } from '../routing/mailbox-delivery-target'
import type { OrchestrationMessageWaiter } from './mailbox-pointer-eligibility'
import type {
  OrchestrationMailboxOwner,
  OrchestrationMailboxTerminal
} from '../routing/mailbox-owner'
import type {
  OrchestrationMailboxPointerSubmitTarget,
  OrchestrationPointerSubmitCheck
} from './mailbox-pointer-submit'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { WriteSettlement } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import type { DeferredPointerComposerState } from '../../../terminal/input/agent-composer-draft-reader'
import type { LaunchedAgentForeground } from '../../../terminal/wait/launched-agent-foreground-verdict'
import type { TerminalRunFactsRegister } from '../../../terminal/lifecycle/terminal-run-facts'
import type { DeferredReservedTypesByMailbox } from './mailbox-pointer-state'

export type OrchestrationMailboxPointerMessage = {
  id: string
  type: string
  sequence: number
  pointer_enter_pending?: number
  pointer_pty_id?: string | null
  pointer_process_incarnation?: string | null
}

export type PointerDeliveryDependencies<TWaiter extends OrchestrationMessageWaiter> = {
  mailboxOwner: OrchestrationMailboxOwner
  deliveryTarget: OrchestrationMailboxDeliveryTarget
  wakeSleepingRecipient?: (mailbox: string, reservedTypes?: ReadonlySet<string>) => void
  getDb: () => OrchestrationDb | null
  getTerminal: (ptyId: string) => OrchestrationMailboxTerminal | null
  /** Whether the terminal may take the pointer plus Enter now: at rest, or mid-turn (input queues);
   *  `stopping` while Orca's Stop holds its typing, a delay that parks nothing. */
  isAgentSettledForDelivery: (
    ptyId: string,
    reservedByMailbox?: DeferredReservedTypesByMailbox
  ) => boolean | 'stopping'
  isPtyAwaitingUserInput: (ptyId: string) => boolean
  getMessageWaiters: (mailboxHandle: string) => ReadonlySet<TWaiter> | undefined
  getCliCommand: (terminalHandle: string) => OrchestrationCliCommand
  resolveSubmitTarget: (ptyId: string) => OrchestrationMailboxPointerSubmitTarget | null
  isLeafPtyProvenAbsent: (ptyId: string) => Promise<boolean>
  redriveMailbox: (mailboxHandle: string, reservedTypes?: ReadonlySet<string>) => void
} & OrchestrationPointerPty

/** How delivery writes a pointer into its PTY and times the Enter after it. */
export type OrchestrationPointerPty = {
  writePty: (ptyId: string, data: string) => WriteSettlement | Promise<WriteSettlement>
  /** The bytes that submit a typed notice. */
  readSubmitInput: (ptyId: string) => Promise<string>
  /** When the agent's running turn began; null while it rests or nothing reports its turns. */
  getRunningTurnStart: (ptyId: string) => number | null
  onTerminalInput: TerminalRunFactsRegister['onInput']
  /** Enter's delay after `pointer` when the PTY's host is Windows; null keeps the default. */
  getWindowsPointerEnterDelayMs: (ptyId: string, pointer: string) => number | null
  /** Bounded catch-up of the PTY's screen model immediately before deciding whether Enter is safe. */
  preparePtyScreenBeforeEnter: (ptyId: string, options?: { deferred?: boolean }) => Promise<void>
  /** A fresh read of what is in front, for a pane whose idle its agent never reported itself. */
  confirmForegroundBeforeEnter: (ptyId: string) => Promise<LaunchedAgentForeground>
  /** Fail-closed synchronous check run immediately before Enter (zero awaits before write). */
  isPtyBlockedBeforeEnter: (ptyId: string) => boolean
  /** Confirms a resumed deferred Enter's staged pointer still owns the caught-up composer. */
  verifyDeferredPointerInComposer: (ptyId: string, pointer: string) => DeferredPointerComposerState
  /** Whether a deferred Enter may retry now (no open prompt, caught-up screen, no live typing). */
  canResumeDeferredEnter: (ptyId: string) => boolean
  /** Monotonic typed-input count so Enter defers even if typing finished during a long Windows delay. */
  readTypedInputRevision: (ptyId: string) => number
  /** Remembers the notice about to be typed, which a delivery that ends with no Enter leaves behind. */
  noteTypedNotice: (ptyId: string, notice: string) => void
  /** Re-arms delivery recheck when Enter is deferred so title-silent panes cannot strand a flight. */
  armDeliveryRecheck: (ptyId: string) => void
  /** Offers the terminal its mail again once the database may take the write it refused. */
  retryFailedWrite: (ptyId: string, error: unknown) => void
  /** True when the database was just found locked: the terminal is offered its mail again later. */
  waitsForLock: (ptyId: string) => boolean
} & OrchestrationPointerSubmitCheck
