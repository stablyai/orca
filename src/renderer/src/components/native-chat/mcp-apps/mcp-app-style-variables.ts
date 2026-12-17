/** The standard MCP Apps style variables, read from Orca's theme tokens. */
export function mcpAppStyleVariables(
  tokens: Readonly<Record<string, string>>
): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ['--color-background-primary', tokens['--background']],
    ['--color-background-secondary', tokens['--card']],
    ['--color-background-tertiary', tokens['--muted']],
    ['--color-background-inverse', tokens['--foreground']],
    ['--color-text-primary', tokens['--foreground']],
    ['--color-text-secondary', tokens['--muted-foreground']],
    ['--color-text-tertiary', tokens['--muted-foreground']],
    ['--color-text-inverse', tokens['--background']],
    ['--color-text-danger', tokens['--destructive']],
    ['--color-border-primary', tokens['--border']],
    ['--color-border-secondary', tokens['--input']],
    ['--color-border-danger', tokens['--destructive']],
    ['--color-ring-primary', tokens['--ring']],
    ['--font-sans', tokens['--font-sans']],
    ['--font-mono', tokens['--font-mono']],
    ['--border-radius-md', tokens['--radius']]
  ]
  return Object.fromEntries(pairs.filter((pair): pair is [string, string] => Boolean(pair[1])))
}
