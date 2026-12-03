import { parse, type ParseError } from 'jsonc-parser'
import { isPlainObject, type HookConfigDecode } from './hooks-json-read'

export function decodeHooksJsonc(
  text: string,
  diagnosticName: string,
  empty: Record<string, unknown> | null
): HookConfigDecode<Record<string, unknown>> {
  const errors: ParseError[] = []
  const parsed: unknown = parse(text, errors)
  if (errors.length > 0) {
    console.warn(
      `Could not parse ${diagnosticName}: ${errors.map((e) => `offset ${e.offset} length ${e.length}`).join(', ')}`
    )
    return { config: null, failureKind: 'parse' }
  }
  return { config: parsed === undefined ? empty : isPlainObject(parsed) ? parsed : null }
}
