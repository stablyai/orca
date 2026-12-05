import type { HandlerContext } from '../dispatch/dispatch'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { getOptionalStringFlagAllowingEmpty } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from './command-result-output'
import { formatJsonLine } from './json-line'
import { projectRows, type UnmatchedField } from './row-field-projection'

/**
 * Listings are what agents read to answer small questions, so piped --json is one line without
 * null-valued keys, and --fields keeps only the named paths of each row.
 */
export function printListingResult<TResult extends object>(
  response: RuntimeRpcSuccess<TResult>,
  { flags, json }: Pick<HandlerContext, 'flags' | 'json'>,
  rowsKey: keyof TResult & string,
  formatter: (value: TResult) => string
): void {
  if (!json) {
    printResult(response, false, formatter)
    return
  }
  const fields = getOptionalStringFlagAllowingEmpty(flags, 'fields')
  const shown = fields === undefined ? response : withProjectedRows(response, rowsKey, fields)
  if (process.stdout.isTTY) {
    printResult(shown, true, formatter)
  } else {
    console.log(formatJsonLine(shown, true))
  }
}

function withProjectedRows<TResult extends object>(
  response: RuntimeRpcSuccess<TResult>,
  rowsKey: keyof TResult & string,
  fields: string
): RuntimeRpcSuccess<TResult> {
  const listed = response.result[rowsKey]
  const { rows, fieldCount, unmatched } = projectRows(Array.isArray(listed) ? listed : [], fields)
  // Rows with nothing in them would read as an answer; a typo has to fail instead.
  if (unmatched.length === fieldCount) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--fields matched nothing. ${describeUnmatchedFields(unmatched)}`
    )
  }
  if (unmatched.length > 0) {
    console.error(`warning: --fields: ${describeUnmatchedFields(unmatched)}`)
  }
  return { ...response, result: { ...response.result, [rowsKey]: rows } }
}

function describeUnmatchedFields(unmatched: UnmatchedField[]): string {
  const levels = new Map<string, { fields: string[]; available: string[] }>()
  for (const { field, under, available } of unmatched) {
    const level = levels.get(under) ?? { fields: [], available }
    level.fields.push(`"${field}"`)
    levels.set(under, level)
  }
  return [...levels]
    .map(([under, { fields, available }]) => {
      const keys = available.length
        ? `${under ? `Keys under ${under}` : 'Row keys'}: ${available.join(', ')}.`
        : `${under} has no keys under it.`
      return `No listed row has ${fields.join(' or ')}. ${keys}`
    })
    .join(' ')
}
