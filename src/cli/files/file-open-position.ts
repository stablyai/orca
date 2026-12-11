import type { RuntimeFileOpenPosition } from '../../shared/file-access/runtime-editor-file-open'
import { getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export function getFileOpenPosition(
  flags: Map<string, string | boolean>
): RuntimeFileOpenPosition | undefined {
  for (const name of ['line', 'column', 'end-line']) {
    if (flags.get(name) === '') {
      throw new RuntimeClientError('invalid_argument', `Missing value for --${name}.`)
    }
  }
  const line = getOptionalPositiveIntegerFlag(flags, 'line')
  const column = getOptionalPositiveIntegerFlag(flags, 'column')
  const endLine = getOptionalPositiveIntegerFlag(flags, 'end-line')
  for (const [name, value] of [
    ['line', line],
    ['column', column],
    ['end-line', endLine]
  ] as const) {
    if (value !== undefined && !Number.isSafeInteger(value)) {
      throw new RuntimeClientError('invalid_argument', `Invalid positive integer for --${name}`)
    }
  }
  if (line === undefined) {
    if (column !== undefined || endLine !== undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--${column !== undefined ? 'column' : 'end-line'} requires --line.`
      )
    }
    return undefined
  }
  if (endLine !== undefined && endLine < line) {
    throw new RuntimeClientError('invalid_argument', '--end-line must be at least --line.')
  }
  return {
    line,
    ...(column === undefined ? {} : { column }),
    ...(endLine === undefined ? {} : { endLine })
  }
}
