import { findOptionOccurrence } from '../../cli/command-option-occurrence'

export class OpenCodeCopyServerRouteError extends Error {
  constructor() {
    super(
      'Remove --server from the OpenCode command or arguments in Settings to open a copy in a CLI.'
    )
  }
}

/** A configured server may not hold the copy saved by this execution host. */
export function assertOpenCodeCopyUsesLocalStore(
  args: readonly string[],
  prefixArgs: readonly string[] = []
): void {
  // An opaque launcher prefix can contain its own terminators before the provider's flags.
  if (
    findOptionOccurrence(prefixArgs, ['--server'], false) ||
    findOptionOccurrence(args, ['--server'], true)
  ) {
    throw new OpenCodeCopyServerRouteError()
  }
}
