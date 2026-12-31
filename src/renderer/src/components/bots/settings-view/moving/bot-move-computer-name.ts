import { useTranslate } from '@/i18n/use-translate'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { getLocalExecutionHostLabel } from '#shared/execution-host/execution-host'

/** A move's computer by name; null is this one, called what the rest of Orca calls it. */
export function useBotMoveComputerName(): (
  computer: string | null,
  name: string | undefined
) => string {
  const t = useTranslate()
  return (computer, name) =>
    computer === null
      ? translateLocalExecutionHostLabel(getLocalExecutionHostLabel(), t)
      : (name ?? '')
}
