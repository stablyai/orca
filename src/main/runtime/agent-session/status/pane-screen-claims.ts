import { claimIdleShellPrompt } from '../../terminal/input/idle-shell-prompt-claim'
import type { PaneAgentIdentities } from './pane-agent-identities'
import type { PaneAgentsDeps } from './pane-agents-contract'

/** Undefined when main's copy of the terminal is missing or incomplete, so an "off" proves nothing. */
export function readPasteMode(
  { output, screens }: Pick<PaneAgentsDeps, 'output' | 'screens'>,
  ptyId: string
): boolean | undefined {
  const emulator = screens.headlessTerminals.get(ptyId)?.emulator
  if (emulator?.takesBracketedPaste) {
    return true
  }
  return !emulator ||
    emulator.hasWriteGap ||
    output.outputSequences.hasGap(ptyId) ||
    screens.prefersProviderSnapshot(ptyId)
    ? undefined
    : false
}

/** Claims what a screen waits for, once, so two senders never both answer it. */
export class PaneScreenClaims {
  constructor(
    private readonly deps: Pick<
      PaneAgentsDeps,
      'host' | 'records' | 'ptyHost' | 'output' | 'screens'
    >,
    private readonly identities: PaneAgentIdentities
  ) {}

  shellPrompt(ptyId: string): Promise<boolean> {
    return this.shellReads(
      ptyId,
      () => this.deps.screens.headlessTerminals.get(ptyId)?.ownership.claimIdlePrompt() === true
    )
  }

  /** Shells switch bracketed paste on for their prompt and off while a command runs. */
  async shellPaste(ptyId: string): Promise<boolean> {
    const { screens } = this.deps
    const takesPaste = (): boolean => readPasteMode(this.deps, ptyId) === true
    await screens.headlessTerminals.get(ptyId)?.writeChain
    // A command can start while the host is asked which program is in front.
    return (await this.shellReads(ptyId, takesPaste)) && takesPaste()
  }

  private shellReads(ptyId: string, atPrompt: () => boolean): Promise<boolean> {
    const { host, ptyHost } = this.deps
    const readPane = host.inputs.getAgentStatusSnapshotForPane
    return claimIdleShellPrompt({
      hasPaneAgent: () => this.mayHoldAgent(ptyId, readPane),
      claimPromptMarker: atPrompt,
      confirmShellForeground: async () =>
        (await ptyHost.ptyController?.confirmShellForeground?.(ptyId)) === true
    })
  }

  /** Succeeds only while the screen still reads as the dialog `prompt` came from. */
  startupDialogChoice(ptyId: string, prompt: string): boolean {
    const { output, screens } = this.deps
    const received = output.getPtyOutputSequence(ptyId)
    // A model behind received output could vouch for a screen Claude has already changed.
    return (
      screens.headlessTerminals.get(ptyId)?.outputSequence === received &&
      screens.trustDialogStatus.claimChoice(ptyId, prompt, received)
    )
  }

  /** With no hook store, no pane or any row at all the answer is yes: a stale row costs only the wait. */
  private mayHoldAgent(
    ptyId: string,
    readPane: PaneAgentsDeps['host']['inputs']['getAgentStatusSnapshotForPane']
  ): boolean {
    const paneKeys = [...this.deps.records.ptyPaneKeys.collect(ptyId)]
    return (
      this.identities.paneAgent(ptyId) !== null ||
      !readPane ||
      paneKeys.length === 0 ||
      paneKeys.some((paneKey) => readPane(paneKey).length > 0)
    )
  }
}
