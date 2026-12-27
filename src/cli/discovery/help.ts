import { withInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import type { CommandSpec } from './command-spec'
import {
  findCommandSpec,
  isCommandGroup,
  matches,
  supportsBrowserPageFlag
} from '../arguments/args'
import { unknownCommandData } from './command-suggestion'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatCommandGroupFlagHelp } from './command-group-flag-help'
import { formatCommandScopedFlagHelp } from './command-scoped-flag-help'
import { BROWSER_GROUP_HELP_TEXT } from './browser-group-help-text'
import { FLAG_HELP_TEXT } from './flag-help-text'
import { formatRootHelp } from './root-help'

export function printHelp(specs: CommandSpec[], commandPath: string[] = []): void {
  console.log(formatHelp(specs, commandPath))
}

function formatHelp(specs: CommandSpec[], commandPath: string[]): string {
  const exactSpec = findCommandSpec(specs, commandPath)
  if (exactSpec) {
    return withInvokedCliCommand(formatCommandHelp(exactSpec))
  }

  if (isCommandGroup(specs, commandPath)) {
    return withInvokedCliCommand(formatGroupHelp(specs, commandPath))
  }

  if (commandPath.length > 0) {
    const { suggestions, nextSteps } = unknownCommandData(specs, commandPath)
    const parent = commandPath.slice(0, -1)
    while (parent.length > 0 && !findCommandSpec(specs, parent) && !isCommandGroup(specs, parent)) {
      parent.pop()
    }
    const help = withInvokedCliCommand(['orca', ...parent, '--help'].join(' '))
    nextSteps.push(`Run \`${help}\` to list available commands or options.`)
    throw new RuntimeClientError('invalid_argument', `Unknown command: ${commandPath.join(' ')}`, {
      suggestions,
      nextSteps
    })
  }

  return withInvokedCliCommand(formatRootHelp(specs))
}

export function formatCommandHelp(spec: CommandSpec): string {
  const lines = [`orca ${spec.path.join(' ')}`, '', `Usage: ${spec.usage}`, '', spec.summary]
  const displayedFlags =
    spec.argumentMode === 'passthrough'
      ? []
      : supportsBrowserPageFlag(spec)
        ? [...spec.allowedFlags, 'page']
        : spec.allowedFlags

  if (displayedFlags.length > 0) {
    lines.push('', 'Options:')
    for (const flag of displayedFlags) {
      lines.push(`  ${formatCommandFlagHelp(flag, spec.path)}`)
    }
  }

  if (spec.notes && spec.notes.length > 0) {
    lines.push('', 'Notes:')
    for (const note of spec.notes) {
      lines.push(`  ${note}`)
    }
  }

  if (spec.examples && spec.examples.length > 0) {
    lines.push('', 'Examples:')
    for (const example of spec.examples) {
      lines.push(`  $ ${example}`)
    }
  }

  return lines.join('\n')
}

export function formatGroupHelp(specs: CommandSpec[], groupPath: string[]): string {
  const group = groupPath.join(' ')
  const lines = [`orca ${group}`, '', `Usage: orca ${group} <command> [options]`, '', 'Commands:']
  const members = specs.filter(
    (spec) =>
      spec.path.length > groupPath.length &&
      matches(spec.path.slice(0, groupPath.length), groupPath)
  )
  const movedTo = retiredGroupDestination(specs, groupPath)
  if (members.length === 0 && movedTo) {
    return formatGroupHelp(specs, movedTo)
  }
  const visible = members.filter((spec) => spec.hidden !== true)
  // A group of only hidden commands was typed by name, so it lists them.
  for (const spec of visible.length > 0 ? visible : members) {
    lines.push(`  ${spec.path.slice(groupPath.length).join(' ').padEnd(18)} ${spec.summary}`)
  }
  if (movedTo) {
    lines.push('', `Other ${group} commands: \`orca ${movedTo.join(' ')} --help\`.`)
  }
  if (group === 'browser') {
    lines.push('', BROWSER_GROUP_HELP_TEXT)
  }
  lines.push('', `Run \`orca ${group} <command> --help\` for command-specific usage.`)
  return lines.join('\n')
}

function retiredGroupDestination(specs: CommandSpec[], groupPath: string[]): string[] | undefined {
  for (const spec of specs) {
    for (const retired of spec.retiredPaths ?? []) {
      if (
        retired.length > groupPath.length &&
        matches(retired.slice(0, groupPath.length), groupPath)
      ) {
        return spec.path.slice(0, spec.path.length - (retired.length - groupPath.length))
      }
    }
  }
  return undefined
}

function formatCommandFlagHelp(flag: string, commandPath: string[]): string {
  const command = commandPath.join(' ')
  return (
    formatCommandScopedFlagHelp(command, flag) ??
    formatCommandGroupFlagHelp(command, flag) ??
    formatFlagHelp(flag)
  )
}

export function formatFlagHelp(flag: string): string {
  return FLAG_HELP_TEXT[flag] ?? `--${flag}`
}
