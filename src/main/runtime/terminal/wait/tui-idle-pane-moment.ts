import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { settlesForMidTurnInput } from './terminal-delivery-refusal'
import { detectTuiIdleBlockedReason } from './terminal-wait-detection'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import type { TerminalWaiter } from './terminal-waiter'
import { evaluateTuiIdle, type TuiIdleVerdict } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

export type PaneMomentSource = TuiIdleEvidenceSource & {
  getForegroundProcess(ptyId: string): Promise<string | null> | null
  /** The pane's rendered viewport, or null when the runtime holds no screen model for it. */
  readVisibleScreen(ptyId: string): Promise<string | null> | null
}

export type PaneMomentVerdict = {
  verdict: TuiIdleVerdict
  /** A mid-turn agent that takes input settles a waiter that accepts it. */
  takesInputNow: boolean
}

type PaneRead = { answer: string | null; moment: PaneMoment }

/** What one pane showed at one moment, read once for every wait looking then: each evaluation can
 *  scan 256 KB of output. A provider read ends the moment, so its answer opens the next one. */
export class PaneMoment {
  private readonly verdicts = new Map<string, PaneMomentVerdict>()
  private blockedReason: RuntimeTerminalWaitBlockedReason | null | undefined
  private screenRead: Promise<PaneRead> | null = null
  private foregroundRead: Promise<PaneRead> | null = null

  constructor(
    private readonly source: PaneMomentSource,
    readonly pty: RuntimePtyWorktreeRecord
  ) {}

  verdictFor({ launchReadiness, acceptsMidTurnInput }: TerminalWaiter): PaneMomentVerdict {
    const key = `${!!launchReadiness}:${!!acceptsMidTurnInput}`
    const known = this.verdicts.get(key)
    if (known) {
      return known
    }
    const { source, pty } = this
    const readWaitText = () => readTerminalWaitText(pty)
    const evidence = ptyTuiIdleEvidence(source, pty, readWaitText, acceptsMidTurnInput)
    const verdict = evaluateTuiIdle({ ...evidence, launchReadiness })
    const ranked = {
      verdict,
      takesInputNow: !!acceptsMidTurnInput && settlesForMidTurnInput(verdict, pty.ptyId, source)
    }
    this.verdicts.set(key, ranked)
    return ranked
  }

  /** The blocker on the screen whose read opened this moment. */
  screenBlockedReason(screen: string): RuntimeTerminalWaitBlockedReason | null {
    if (this.blockedReason === undefined) {
      const agent = this.source.getPaneAgent(this.pty.ptyId)
      this.blockedReason = detectTuiIdleBlockedReason(screen, agent)
    }
    return this.blockedReason
  }

  readScreen(): Promise<PaneRead> | null {
    return (this.screenRead ??= this.opensNext(this.source.readVisibleScreen(this.pty.ptyId)))
  }

  readForeground(): Promise<PaneRead> | null {
    return (this.foregroundRead ??= this.opensNext(
      this.source.getForegroundProcess(this.pty.ptyId)
    ))
  }

  private opensNext(read: Promise<string | null> | null): Promise<PaneRead> | null {
    return (
      read && read.then((answer) => ({ answer, moment: new PaneMoment(this.source, this.pty) }))
    )
  }
}
