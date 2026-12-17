import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { readCheckoutConversion } from './checkout-conversion'
import { findTextconvDriver } from './textconv-driver'

/**
 * How a path with a textconv driver is shown: `textconv` is the text `git diff` shows (read-only
 * sides); `checkout` is what checkout writes, so reverts into an editable side restore real bytes.
 */
export type BlobConversion = {
  mode: 'textconv' | 'checkout'
  hasDriver: Promise<boolean>
  /** False when a configured command or an unstampable input shapes the bytes, so caching cannot prove them. */
  cacheable: Promise<boolean>
}

/** Start one driver lookup to share between both sides of a diff. */
export function blobConversion(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  mode: BlobConversion['mode'] = 'textconv'
): BlobConversion {
  const hasTextconv = findTextconvDriver(worktreePath, filePath, options).then(
    (driver) => driver !== null
  )
  if (mode === 'textconv') {
    return { mode, hasDriver: hasTextconv, cacheable: hasTextconv.then((has) => !has) }
  }
  // The working tree holds what checkout wrote, so its stored side is shown the same way.
  const both = Promise.all([hasTextconv, readCheckoutConversion(worktreePath, filePath, options)])
  return {
    mode,
    hasDriver: both.then(([hasTextconv, checkout]) => hasTextconv || checkout.applies),
    cacheable: both.then(
      ([hasTextconv, checkout]) =>
        !hasTextconv && !checkout.external && (!checkout.applies || checkout.stamp !== null)
    )
  }
}
