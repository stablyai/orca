const ON_CALLERS_ORCA_COMMANDS: ReadonlySet<string> = new Set(['send', 'reply', 'worker-start'])

export function runsOnCallersOrca(
  commandPath: readonly string[],
  flags: ReadonlyMap<string, string | boolean>
): boolean {
  return (
    commandPath[0] === 'orchestration' &&
    ON_CALLERS_ORCA_COMMANDS.has(commandPath[1] ?? '') &&
    flags.has('on')
  )
}
