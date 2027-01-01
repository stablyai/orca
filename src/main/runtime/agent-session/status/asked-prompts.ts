import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { parseNativeChatApprovalEnvelope } from '#shared/native-chat/input/approvals/native-chat-approval-envelope'
import { parseAskFromStatus } from '#shared/native-chat/input/native-chat-ask'
import { readTerminalQuestion, squashTerminalWords } from '#shared/terminal/input/terminal-question'
import type { PaneAgentsDeps } from './pane-agents-contract'

const LOOK_AFTER_MS = 50
const MAX_ASKED = 32

type Prompt = Pick<AgentStatusEntry, 'toolName' | 'toolInput'> & { interactivePrompt: string }

type Pane = {
  /** All its agent asked for since it last asked nothing. */
  readonly asked: Map<string, Prompt>
  readonly republish: () => void
  waiting: boolean
  shown?: Prompt & { at: number }
  sawNone?: boolean
  timer?: ReturnType<typeof setTimeout>
  unsubscribe?: () => void
}

/**
 * Helpers that ask at once wait in line, and their terminal shows one question at a time, in an order no hook
 * tells and without one as the next comes up. So with several asked, its screen says which one it is.
 */
export class AskedPrompts {
  private readonly panes = new Map<string, Pane>()

  constructor(private readonly deps: Pick<PaneAgentsDeps, 'records' | 'output' | 'screens'>) {}

  follow(
    paneKey: string,
    { state, toolName, toolInput, interactivePrompt }: Partial<AgentStatusEntry>,
    republish: () => void
  ): void {
    const waiting = state === 'waiting'
    const known = this.panes.get(paneKey)
    const pane = known ?? { asked: new Map(), republish, waiting }
    if (waiting && interactivePrompt) {
      pane.asked.set(interactivePrompt, { toolName, toolInput, interactivePrompt })
      this.panes.set(paneKey, pane)
    } else if (!known) {
      return
    }
    pane.waiting = waiting
    if (pane.asked.size > MAX_ASKED || (!waiting && pane.asked.size === 1)) {
      this.forget(paneKey)
    } else if (pane.asked.size > 1) {
      this.lookSoon(paneKey, pane)
    }
  }

  forget(paneKey: string): void {
    const pane = this.panes.get(paneKey)
    this.panes.delete(paneKey)
    clearTimeout(pane?.timer)
    pane?.unsubscribe?.()
    if (pane?.shown) {
      pane.republish()
    }
  }

  /** What the terminal shows now, see `readTerminalQuestion`; undefined too while its screen is not at hand. */
  readQuestion(ptyId: string): string | null | undefined {
    return readTerminalQuestion(this.deps.screens.trustedScreens.read(ptyId)?.lines ?? [])
  }

  /** Which of several asked at once `question` is: null for none known by it, undefined with no more than one. */
  named(paneKeys: readonly string[], question: string): Prompt | null | undefined {
    const several = paneKeys
      .flatMap((key) => this.panes.get(key) ?? [])
      .find((pane) => pane.asked.size > 1)
    const [best] = [...(several?.asked.values() ?? [])]
      .map((prompt) => ({ prompt, length: lengthShown(question, prompt.interactivePrompt) }))
      .sort((a, b) => b.length - a.length)
    return best && (best.length > 0 ? best.prompt : null)
  }

  /** The pane's status with the question its terminal shows, where its hooks name another or none. */
  overStatus(paneKey: string, status: AgentStatusEntry | undefined): AgentStatusEntry | undefined {
    const shown = this.panes.get(paneKey)?.shown
    const known = status?.state === 'waiting' ? status.interactivePrompt : undefined
    if (!status || !shown || known === shown.interactivePrompt) {
      return status
    }
    const { at, ...prompt } = shown
    const updatedAt = Math.max(status.updatedAt, at)
    return { ...status, ...prompt, state: 'waiting', stateStartedAt: at, updatedAt }
  }

  private lookSoon(paneKey: string, pane: Pane): void {
    const ptyId = this.deps.records.getLivePtyIdForPaneKey(paneKey)
    if (!ptyId || pane.timer) {
      return
    }
    const again = () => this.lookSoon(paneKey, pane)
    pane.unsubscribe ??= this.deps.output.subscribeToTerminalData(ptyId, again)
    pane.timer = setTimeout(async () => {
      await this.deps.screens.trustedScreens.catchUp(ptyId).catch(() => {})
      pane.timer = undefined
      if (this.panes.get(paneKey) === pane) {
        this.settle(paneKey, pane, this.readQuestion(ptyId))
      }
    }, LOOK_AFTER_MS)
    pane.timer.unref?.()
  }

  private settle(paneKey: string, pane: Pane, question: string | null | undefined): void {
    const shown = (question && this.named([paneKey], question)) || undefined
    if (shown?.interactivePrompt !== pane.shown?.interactivePrompt) {
      pane.shown = shown && { ...shown, at: Date.now() }
      pane.republish()
    }
    const sawNone = !question && !pane.waiting
    if (sawNone && pane.sawNone) {
      this.forget(paneKey)
    } else if (sawNone) {
      // The next one can be a moment away.
      this.lookSoon(paneKey, pane)
    }
    pane.sawNone = sawNone
  }
}

/** How much of what was asked stands in the question: one command can begin like another. */
function lengthShown(question: string, interactivePrompt: string): number {
  const approval = parseNativeChatApprovalEnvelope(interactivePrompt)
  const summary = squashTerminalWords(approval?.summary ?? '').replace(/(?:\u2026|\.\.\.)$/, '')
  // A file is shown by its name.
  const name = (approval?.tool !== 'Bash' && summary.split(/[\\/]/).at(-1)) || ''
  const asked = parseAskFromStatus(interactivePrompt)?.questions ?? []
  return Math.max(
    ...[summary, name, ...asked.map((each) => squashTerminalWords(each.question))].map((words) =>
      question.includes(words) ? words.length : 0
    )
  )
}
