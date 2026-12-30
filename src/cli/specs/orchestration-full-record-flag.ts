import type { CommandSpec } from '../discovery/command-spec'

// Output is the concise agent view by default; --full prints the whole record Orca returned.
export function withFullRecordFlag(spec: CommandSpec): CommandSpec {
  if (spec.allowedFlags.includes('full')) {
    return spec
  }
  return {
    path: spec.path,
    aliases: spec.aliases,
    retiredPaths: spec.retiredPaths,
    argumentMode: spec.argumentMode,
    destructive: spec.destructive,
    hidden: spec.hidden,
    summary: spec.summary,
    rootHelp: spec.rootHelp,
    usage: spec.usage.replace(/\[--json\]$/, '[--json] [--full]'),
    allowedFlags: [...spec.allowedFlags, 'full'],
    repeatableFlags: spec.repeatableFlags,
    booleanFlags: spec.booleanFlags,
    valueFlags: spec.valueFlags,
    positionalArgs: spec.positionalArgs,
    variadicPositional: spec.variadicPositional,
    examples: spec.examples,
    notes: spec.notes,
    browserPageTarget: spec.browserPageTarget,
    identityFlagRoles: spec.identityFlagRoles
  }
}
