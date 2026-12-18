/** Parses Linux `/proc/<pid>/stat` field 22 (process start time in clock ticks since boot). */
export function parseLinuxStartTicks(statLine: string): string | null {
  const commandEnd = statLine.lastIndexOf(')')
  if (commandEnd === -1) {
    return null
  }
  // Field 22 is index 19 after removing pid and the parenthesized command.
  const startTicks = statLine
    .slice(commandEnd + 1)
    .trim()
    .split(/\s+/)[19]
  return startTicks ?? null
}
