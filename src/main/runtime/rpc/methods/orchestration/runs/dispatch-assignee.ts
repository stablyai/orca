import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export function resolveDispatchTerminal(
  runtime: OrcaRuntimeService,
  handle: string,
  sessionOnly: boolean,
  inject: boolean | undefined
) {
  const dispatchAuthority = sessionOnly ? null : runtime.getOrchestrationDispatchAuthority(handle)
  const assigneePaneKey = sessionOnly
    ? undefined
    : (dispatchAuthority?.paneKey ?? runtime.getTerminalPaneKey(handle) ?? undefined)
  if (
    !inject &&
    handle.startsWith('term_') &&
    !dispatchAuthority &&
    !assigneePaneKey &&
    !runtime.getTerminalPtyIdForHandle(handle)
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      `Terminal handle ${handle} was not found. Pass the full handle from \`orca terminal list --json\` as --to.`,
      { effectsApplied: false }
    )
  }
  const processIncarnation =
    dispatchAuthority?.paneKey && dispatchAuthority.processIncarnation
      ? dispatchAuthority.processIncarnation
      : undefined
  return { dispatchAuthority, assigneePaneKey, processIncarnation }
}
