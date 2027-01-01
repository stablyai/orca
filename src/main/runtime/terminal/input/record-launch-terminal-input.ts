import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { isGjcSetupScreen } from '../wait/gjc-launch-screen'

// Only navigation on a positively identified, current setup screen is exempt from cancelling
// the pending launch body. It still counts as user input for every other lifecycle consumer.
// oxlint-disable-next-line no-control-regex -- literal terminal navigation keys.
const SETUP_KEY = /^(?:\r|\u001b|\u001b(?:\[(?:1;1(?::[123])?)?[ABCD]|O[ABCD]))$/

export function recordLaunchTerminalInput(
  runtime: OrcaRuntimeService | undefined,
  ptyId: string,
  kind: TerminalInputKind,
  data: string
): void {
  if (!runtime) {
    return
  }
  const { records, agents } = runtime.parts
  const setupNavigation =
    kind === 'driving' &&
    SETUP_KEY.test(data) &&
    records.ptysById.get(ptyId)?.launchAgent === 'gajae-code' &&
    isGjcSetupScreen(agents.tuiIdleEvidenceSource.readCaughtUpRuledScreen?.(ptyId)?.lines)
  records.terminalRunFacts.recordInput(ptyId, kind, data, undefined, setupNavigation)
}
