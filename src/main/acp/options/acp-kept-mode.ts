import type { SessionConfigOption } from '../generated/acp-protocol.generated'

/** The mode Orca derived from a legacy `modes` list, which agents never report as an option. */
export function isDerivedAcpMode(option: SessionConfigOption): boolean {
  return option.category === 'mode' && option._meta?.orcaLegacyMode === true
}

/** A report naming only the derived mode is the chat's own legacy mode write: every other setting
 *  stays. Any other report is the agent's, which replaces them and keeps an unnamed derived mode. */
export function keepAcpMode(
  previous: readonly SessionConfigOption[],
  options: SessionConfigOption[]
): SessionConfigOption[] {
  if (options.length > 0 && options.every(isDerivedAcpMode)) {
    const named = new Set(options.map((option) => option.id))
    return [...previous.filter((option) => !named.has(option.id)), ...options]
  }
  const derived = previous.filter(
    (option) => isDerivedAcpMode(option) && !options.some((named) => named.id === option.id)
  )
  return derived.length === 0 ? options : [...options, ...derived]
}
