import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export function getMissedRunGraceMinutesFlag(
  flags: Map<string, string | boolean>
): number | undefined {
  const name = 'missed-run-grace-minutes'
  const text = getOptionalStringFlag(flags, name)?.trim()
  if (text === undefined) {
    return undefined
  }
  const value = Number(text)
  if (text === '' || !Number.isFinite(value)) {
    throw new RuntimeClientError('invalid_argument', `Invalid numeric value for --${name}`)
  }
  if (!Number.isSafeInteger(value) || value < 0 || hasFractionalDecimalDigits(text)) {
    throw new RuntimeClientError('invalid_argument', `Invalid non-negative integer for --${name}`)
  }
  return value
}

function hasFractionalDecimalDigits(text: string): boolean {
  const decimal = /^[+-]?(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text)
  if (!decimal) {
    return false // Number already validated the radix-prefixed integer.
  }
  // Check the unrounded digits: Number can erase a fraction or turn it into zero.
  const [, whole, fraction = '', exponent = '0'] = decimal
  const lastNonZero = (whole + fraction).search(/[1-9]0*$/)
  return lastNonZero !== -1 && lastNonZero >= whole.length + Number(exponent)
}
