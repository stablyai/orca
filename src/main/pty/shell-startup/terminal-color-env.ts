export function removeInheritedNoColor(
  env: Record<string, string>,
  explicitEnv?: Readonly<Record<string, string>>
): void {
  // Parent log settings must not disable terminal color; user startup files may still override.
  // Why: a value the user set for this terminal (project env vars) is not inherited and must survive.
  const inherited = (key: string): boolean => explicitEnv?.[key] === undefined
  if (inherited('NO_COLOR')) {
    delete env.NO_COLOR
  }
  if (env.FORCE_COLOR === '0' && inherited('FORCE_COLOR')) {
    delete env.FORCE_COLOR
  }
  if (env.CLICOLOR === '0' && inherited('CLICOLOR')) {
    delete env.CLICOLOR
  }
}
