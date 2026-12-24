import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { AutomaticPaneMover, UNSENT_INPUT, type AutomaticPaneMoveDeps } from './automatic-pane-move'

type ComposerReader = {
  composerHoldsUnsentText: (ptyId: string) => boolean
  readUnsentText: (ptyId: string) => Promise<boolean | null>
}

/** The mover for real terminals: it leaves a pane alone while its composer holds unsent text. */
export function createUnsentTextPaneMover(
  composers: ComposerReader,
  notifier: () => RuntimeNotifier | null,
  deps: Omit<AutomaticPaneMoveDeps, 'onHeldForUnsentText' | 'readUnsentText'>
): AutomaticPaneMover {
  return new AutomaticPaneMover({
    ...deps,
    restartRefusalBeforeStop: (pty, discard) =>
      deps.restartRefusalBeforeStop(pty) ??
      (!discard && composers.composerHoldsUnsentText(pty.ptyId) ? UNSENT_INPUT : null),
    readUnsentText: (ptyId) => composers.readUnsentText(ptyId),
    onHeldForUnsentText: (agent, { pty }) =>
      notifier()?.agentHeldForUnsentText?.(pty.ptyId, { agent, worktreeId: pty.worktreeId })
  })
}
