import type { parseArgs, ParseArgsConfig } from 'node:util'

export type Flags = ReturnType<typeof parseArgs>['values']

export type Command = {
  /** The words that select it, then its arguments: 'token issue <machine>'. */
  usage: string
  options?: NonNullable<ParseArgsConfig['options']>
  /** Resolves to the exit code; nothing means success. */
  run: (args: string[], flags: Flags) => Promise<number | void>
}

export function text(flags: Flags, name: string): string | undefined {
  const value = flags[name]
  return typeof value === 'string' ? value : undefined
}
