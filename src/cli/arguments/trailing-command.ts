/**
 * The command after a standalone `--`, which `orca keys run` runs. Split off before flag parsing so
 * the program's own flags are never read as Orca's.
 */
let trailing: string[] | null = null

export function splitTrailingCommand(argv: readonly string[]): string[] {
  const index = argv.indexOf('--')
  if (index === -1) {
    trailing = null
    return [...argv]
  }
  trailing = argv.slice(index + 1)
  return argv.slice(0, index)
}

/** Null when the command line had no `--`. */
export function trailingCommand(): string[] | null {
  return trailing
}
