import type { MessageRow } from '../../db/orchestration-records'
import type { StructuredMailResend } from '../structured-mail/structured-mail-custody'

export function isStructuredMailResend(
  input: readonly MessageRow[] | readonly StructuredMailResend[]
): input is readonly StructuredMailResend[] {
  return input.length > 0 && 'row' in input[0]!
}
