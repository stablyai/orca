import { getOptionalStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import { parseSizeMib } from '../../../shared/orchestration/hosts/host-resources-contract'

/** A size flag ("6g", "1536m", plain MiB) as MiB; null for "null" (back to the default). */
export function getOptionalSizeMibFlag(
  flags: Map<string, string | boolean>,
  name: string,
  options: { nullable: boolean }
): number | null | undefined {
  const value = getOptionalStringFlag(flags, name)
  if (value === undefined) {
    return undefined
  }
  if (value === 'null' && options.nullable) {
    return null
  }
  const mib = parseSizeMib(value)
  if (mib === null) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--${name} takes a size such as 6g, 1536m or 2048 (MiB)${options.nullable ? ', or null' : ''}; got "${value}".`
    )
  }
  return mib
}
