import type { AgentSessionRename } from '../../../../shared/agent-launch/catalog/agent-session-rename-command'
import { isHeldAgentPromptDraft } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { typeAgentTuiCommand } from '../../../../shared/agent-launch/startup/agent-tui-command-typing'

// A TUI echoes keys and pastes a beat after they land; Enter waits up to half a second for it.
const ECHO_READS = 10
const ECHO_SETTLE_MS = 50

export type AgentSessionRenamePane = {
  paneKey: string
  agent: string
  /** The provider conversation the pane runs; null until its agent reports one. */
  sessionId: string | null
  /** Orca reads this agent's composer, so an unreadable one is a dialog or a repaint, never a pass. */
  readsComposer: boolean
}

/** Which write a paste's check precedes; `retry` is an Enter repeated after the first one landed. */
export type AgentSessionRenamePasteStage = 'paste' | 'enter' | 'retry'

/** One delivery's writes to one pane; each check throws to stop before its write. */
export type AgentSessionRenameWriter = {
  /** Pastes `text` and submits it with the agent's own Enter timing; `withheld` when Enter was not
   *  pressed because a dialog or someone's typing appeared after the paste. */
  paste: (
    text: string,
    beforeWrite: (stage: AgentSessionRenamePasteStage) => Promise<void>
  ) => Promise<'submitted' | 'withheld'>
  /** One key per write; false when the terminal refused it. */
  typeKey: (key: string) => Promise<boolean>
  /** Runs `run` while no other Orca prompt writes to the pane. */
  exclusive: <T>(run: () => Promise<T>) => Promise<T>
  /** Erases a composer that holds (part of) `text`. */
  clear: (text: string) => Promise<void>
  close: () => void
}

/** What a delivery reads of the pane before each write. */
export type AgentSessionRenameComposerReads = {
  /** The composer's text, `''` when empty; null when no caught-up screen shows a composer Orca reads. */
  readComposer: (pane: AgentSessionRenamePane) => Promise<string | null>
  isUserTyping: (pane: AgentSessionRenamePane) => boolean
  /** Changes whenever the user types into the pane; Orca's own writes leave it alone. */
  readTypedInputMark: (pane: AgentSessionRenamePane) => number
}

export type AgentSessionRenameWriteTarget = {
  rename: AgentSessionRename
  pane: () => AgentSessionRenamePane
  /** Before the first write: still the newest rename, for the tab's sole agent pane. */
  isNewest: () => boolean
  /** The agent is still idle and takes input, read again once a typed rename holds the pane. */
  isReady: () => Promise<boolean>
  /** After it: the pane still runs the rename's session. */
  runsSession: () => boolean
  onFirstWrite: () => void
}

/** Not now: the rename stays pending for a later edge or recheck. */
export class AgentSessionRenameHeld extends Error {}

/** Types `target`'s rename into its agent; throws AgentSessionRenameHeld when it stopped short. */
export async function writeAgentSessionRename(
  reads: AgentSessionRenameComposerReads,
  writer: AgentSessionRenameWriter,
  target: AgentSessionRenameWriteTarget
): Promise<void> {
  const write = new AgentSessionRenameWrite(reads, writer, target)
  await (target.rename.delivery === 'typed'
    ? writer.exclusive(async () => {
        // The prompt that held the slot may have started a turn since readiness was read.
        if (!(await target.isReady())) {
          throw new AgentSessionRenameHeld('agent_session_rename_not_ready')
        }
        await write.typeKeys()
      })
    : write.paste())
}

class AgentSessionRenameWrite {
  /** The user's typing mark when Orca made its first write; null before it. */
  private mark: number | null = null
  private cleaned = false

  constructor(
    private readonly reads: AgentSessionRenameComposerReads,
    private readonly writer: AgentSessionRenameWriter,
    private readonly target: AgentSessionRenameWriteTarget
  ) {}

  async paste(): Promise<void> {
    const { text } = this.target.rename
    let submit: 'submitted' | 'withheld'
    try {
      submit = await this.writer.paste(text, async (stage) => {
        if (stage === 'paste') {
          await this.checkWrite('')
          return
        }
        try {
          await this.checkWrite(text)
        } catch (error) {
          // A retried Enter follows one that landed: the agent may already hold the command.
          if (stage === 'enter') {
            await this.clearOwnText()
          }
          throw error
        }
      })
    } catch (error) {
      // The paste may have landed with no Enter after it (a refused Enter write).
      await this.clearOwnText()
      throw error
    }
    if (submit === 'withheld') {
      await this.clearOwnText()
      throw new AgentSessionRenameHeld('agent_session_rename_enter_withheld')
    }
  }

  async typeKeys(): Promise<void> {
    let typed = ''
    try {
      const outcome = await typeAgentTuiCommand({
        command: this.target.rename.text,
        clearInput: false,
        write: async (key) => {
          await this.checkWrite(typed)
          if (!(await this.writer.typeKey(key))) {
            return 'rejected'
          }
          typed += key
          return 'accepted'
        }
      })
      if (outcome !== 'accepted') {
        throw new AgentSessionRenameHeld('agent_session_rename_key_refused')
      }
    } catch (error) {
      if (typed !== '') {
        await this.clearOwnText()
      }
      throw error
    }
  }

  /** Before each write, `expected` being what Orca has written so far. A newer name or the setting
   *  stops only the first write: once started, the delivery finishes or cleans up after itself. */
  private async checkWrite(expected: string): Promise<void> {
    const first = expected === ''
    const enter = expected === this.target.rename.text
    const pane = this.target.pane()
    const assertUntouched = (): void => {
      if (!(first ? this.target.isNewest() : this.target.runsSession())) {
        throw new AgentSessionRenameHeld('agent_session_rename_stale')
      }
      if (
        this.reads.isUserTyping(pane) ||
        (this.mark !== null && this.reads.readTypedInputMark(pane) !== this.mark)
      ) {
        throw new AgentSessionRenameHeld('agent_session_rename_user_typing')
      }
    }
    for (let read = 1; ; read += 1) {
      assertUntouched()
      const draft = await this.reads.readComposer(pane)
      // A key typed during the read may not be painted yet.
      assertUntouched()
      const shown = readOwnText(draft, expected, pane.readsComposer)
      if (shown === 'own' || (shown === 'behind' && !enter && !first)) {
        if (first) {
          this.mark = this.reads.readTypedInputMark(pane)
          this.target.onFirstWrite()
        }
        return
      }
      if (shown === 'other' || first || read >= ECHO_READS) {
        throw new AgentSessionRenameHeld('agent_session_rename_composer_changed')
      }
      await new Promise((resolve) => setTimeout(resolve, ECHO_SETTLE_MS))
    }
  }

  /** After a stop past the first write: Orca's own text leaves the composer; anything the user typed
   *  into it stays, as a withheld dispatch's text does, and the rename waits for an empty composer. */
  private async clearOwnText(): Promise<void> {
    if (this.cleaned) {
      return
    }
    this.cleaned = true
    const pane = this.target.pane()
    const untouched = (): boolean =>
      this.mark !== null && this.reads.readTypedInputMark(pane) === this.mark
    if (!untouched()) {
      return
    }
    const draft = await this.reads.readComposer(pane)
    const shown = readOwnText(draft, this.target.rename.text, pane.readsComposer)
    if (untouched() && draft !== '' && (shown === 'own' || shown === 'behind')) {
      // The stop's own reason is the one reported; a failed clear leaves a composer the next attempt waits on.
      await this.writer.clear(this.target.rename.text).catch(() => {})
    }
  }
}

/** What the composer holds against `expected`, Orca's own text so far: all of it (`own`), a part
 *  not echoed yet (`behind`), nothing readable (`unread`), or anything else (`other`). A composer
 *  Orca cannot read at all passes, its safety left to the hook and typing checks. */
function readOwnText(
  draft: string | null,
  expected: string,
  readsComposer: boolean
): 'own' | 'behind' | 'unread' | 'other' {
  if (draft === null) {
    return readsComposer ? 'unread' : 'own'
  }
  const shown = draft.replace(/\s+/gu, ' ').trim()
  if (expected === '' ? shown === '' : isHeldAgentPromptDraft(draft, expected, 0)) {
    return 'own'
  }
  return expected.replace(/\s+/gu, ' ').startsWith(shown) ? 'behind' : 'other'
}
