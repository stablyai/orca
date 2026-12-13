import { PluginHookDeniedError } from '../../../../plugins/hooks/plugin-hook-dispatch'
import { StructuredMailNoRunningAgentError } from './restored-mail-admission'

export class StructuredMailObsoleteError extends Error {}

/** How a mail send that threw before admission ends; anything else is rethrown. A plugin's denied
 *  prompt is refused, so its card is released and asked again later; the mail stays owed. */
export function structuredMailSendThrew(
  error: unknown
): { kind: 'obsolete' } | { kind: 'refused'; final?: true } {
  if (error instanceof StructuredMailObsoleteError) {
    return { kind: 'obsolete' }
  }
  if (error instanceof StructuredMailNoRunningAgentError) {
    return error.final ? { kind: 'refused', final: true } : { kind: 'refused' }
  }
  if (error instanceof PluginHookDeniedError) {
    return { kind: 'refused' }
  }
  throw error
}
