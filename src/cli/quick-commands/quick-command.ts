import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  TerminalQuickCommand,
  TerminalQuickCommandAction,
  TerminalQuickCommandScope
} from '#shared/terminal/quick-commands/terminal-quick-command-types'
import {
  getTerminalQuickCommandAction,
  getTerminalQuickCommandBody,
  getTerminalQuickCommandScope,
  isTerminalAgentQuickCommand,
  supportsTerminalAgentQuickCommand
} from '#shared/terminal/quick-commands/terminal-quick-commands'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'
import {
  getOptionalStringFlag,
  getRequiredNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'

function resolveScopeFlag(
  flags: Map<string, string | boolean>,
  fallback?: TerminalQuickCommandScope
): TerminalQuickCommandScope {
  const rawScope = getOptionalStringFlag(flags, 'scope')
  const rawRepo = getOptionalStringFlag(flags, 'repo')?.trim()
  if (rawScope !== undefined && rawScope !== 'global' && rawScope !== 'repo') {
    throw new RuntimeClientError('invalid_argument', '--scope must be global or repo')
  }
  const scopeType = rawScope ?? (rawRepo ? 'repo' : fallback?.type ?? 'global')
  if (scopeType === 'global') {
    if (rawRepo) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--repo cannot be used with --scope global'
      )
    }
    return { type: 'global' }
  }
  const repoId = rawRepo ?? (fallback?.type === 'repo' ? fallback.repoId : undefined)
  if (!repoId) {
    throw new RuntimeClientError('invalid_argument', '--repo <repoId> is required for --scope repo')
  }
  return { type: 'repo', repoId }
}

function resolveAppendEnterFlag(
  flags: Map<string, string | boolean>,
  defaultValue: boolean
): boolean {
  const hasEnable = flags.get('append-enter') === true
  const hasDisable = flags.get('no-append-enter') === true
  if (hasEnable && hasDisable) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass either --append-enter or --no-append-enter, not both'
    )
  }
  if (hasDisable) {
    return false
  }
  if (hasEnable) {
    return true
  }
  return defaultValue
}

function resolveCommandTextFlag(
  flags: Map<string, string | boolean>,
  required: boolean
): string | undefined {
  const hasCommand = flags.has('command')
  const hasFile = flags.has('command-file')
  if (hasCommand && hasFile) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass either --command or --command-file, not both'
    )
  }
  if (hasFile) {
    const filePath = getRequiredNonBlankStringFlag(flags, 'command-file')
    try {
      return readFileSync(filePath, 'utf8')
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new RuntimeClientError('invalid_argument', `Failed to read --command-file: ${message}`)
    }
  }
  if (hasCommand) {
    return getRequiredStringFlag(flags, 'command')
  }
  if (required) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing required --command or --command-file'
    )
  }
  return undefined
}

function formatQuickCommand(command: TerminalQuickCommand): string {
  const scope = getTerminalQuickCommandScope(command)
  const scopeLabel = scope.type === 'repo' ? `repo:${scope.repoId}` : 'global'
  const action = getTerminalQuickCommandAction(command)
  const body = getTerminalQuickCommandBody(command)
  return `${command.id}\t${command.label}\t[${scopeLabel}]\t${action}\t${body}`
}

async function fetchQuickCommands(ctx: HandlerContext): Promise<TerminalQuickCommand[]> {
  const response = await ctx.client.call('settings.getTerminalQuickCommands')
  return response.result?.terminalQuickCommands ?? []
}

function findQuickCommandById(
  commands: readonly TerminalQuickCommand[],
  id: string
): TerminalQuickCommand {
  const found = commands.find((command) => command.id === id)
  if (!found) {
    throw new RuntimeClientError('not_found', `Quick Command not found: ${id}`)
  }
  return found
}

export const QUICK_COMMAND_HANDLERS: Record<string, CommandHandler> = {
  'quick-command list': async (ctx) => {
    const rawScope = getOptionalStringFlag(ctx.flags, 'scope')
    if (rawScope !== undefined && rawScope !== 'global' && rawScope !== 'repo') {
      throw new RuntimeClientError('invalid_argument', '--scope must be global or repo')
    }
    const repoFilter = getOptionalStringFlag(ctx.flags, 'repo')?.trim()
    const commands = await fetchQuickCommands(ctx)
    const filtered = commands.filter((command) => {
      const scope = getTerminalQuickCommandScope(command)
      if (rawScope && scope.type !== rawScope) {
        return false
      }
      if (repoFilter && (scope.type !== 'repo' || scope.repoId !== repoFilter)) {
        return false
      }
      return true
    })
    printResult(
      ctx,
      { quickCommands: filtered },
      () =>
        filtered.length === 0
          ? 'No Quick Commands found.'
          : filtered.map(formatQuickCommand).join('\n')
    )
  },

  'quick-command show': async (ctx) => {
    const id = getRequiredNonBlankStringFlag(ctx.flags, 'id')
    const commands = await fetchQuickCommands(ctx)
    const command = findQuickCommandById(commands, id)
    printResult(ctx, { quickCommand: command }, () => formatQuickCommand(command))
  },

  'quick-command add': async (ctx) => {
    const label = getRequiredNonBlankStringFlag(ctx.flags, 'label').trim()
    const rawAction = getOptionalStringFlag(ctx.flags, 'action') ?? 'terminal-command'
    if (rawAction !== 'terminal-command' && rawAction !== 'agent-prompt') {
      throw new RuntimeClientError(
        'invalid_argument',
        '--action must be terminal-command or agent-prompt'
      )
    }
    const action: TerminalQuickCommandAction = rawAction
    const scope = resolveScopeFlag(ctx.flags)
    const body = resolveCommandTextFlag(ctx.flags, true)!
    const id = `qc-${randomUUID().slice(0, 8)}`

    let command: TerminalQuickCommand
    if (action === 'agent-prompt') {
      const agent = getRequiredNonBlankStringFlag(ctx.flags, 'agent')
      if (!supportsTerminalAgentQuickCommand(agent)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `Unsupported agent for agent-prompt Quick Command: ${agent}`
        )
      }
      if (ctx.flags.get('append-enter') === true || ctx.flags.get('no-append-enter') === true) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--append-enter and --no-append-enter only apply to terminal-command Quick Commands'
        )
      }
      command = { id, label, action: 'agent-prompt', agent, prompt: body, scope }
    } else {
      const appendEnter = resolveAppendEnterFlag(ctx.flags, true)
      command = { id, label, action: 'terminal-command', command: body, appendEnter, scope }
    }

    const response = await ctx.client.call('settings.updateTerminalQuickCommands', {
      mutation: { type: 'upsert', command }
    })
    const saved =
      response.result?.terminalQuickCommands.find((item) => item.id === id) ?? command
    printResult(ctx, { quickCommand: saved }, () => `Added Quick Command ${saved.id}: ${saved.label}`)
  },

  'quick-command edit': async (ctx) => {
    const id = getRequiredNonBlankStringFlag(ctx.flags, 'id')
    const commands = await fetchQuickCommands(ctx)
    const existing = findQuickCommandById(commands, id)

    const label = ctx.flags.has('label')
      ? getRequiredNonBlankStringFlag(ctx.flags, 'label').trim()
      : existing.label
    const scope =
      ctx.flags.has('scope') || ctx.flags.has('repo')
        ? resolveScopeFlag(ctx.flags, getTerminalQuickCommandScope(existing))
        : getTerminalQuickCommandScope(existing)
    const nextBody = resolveCommandTextFlag(ctx.flags, false)

    let updated: TerminalQuickCommand
    if (isTerminalAgentQuickCommand(existing)) {
      if (ctx.flags.get('append-enter') === true || ctx.flags.get('no-append-enter') === true) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--append-enter and --no-append-enter only apply to terminal-command Quick Commands'
        )
      }
      updated = {
        ...existing,
        label,
        scope,
        prompt: nextBody ?? existing.prompt
      }
    } else {
      const appendEnter = resolveAppendEnterFlag(ctx.flags, existing.appendEnter)
      updated = {
        ...existing,
        action: 'terminal-command',
        label,
        scope,
        command: nextBody ?? existing.command,
        appendEnter
      }
    }

    const response = await ctx.client.call('settings.updateTerminalQuickCommands', {
      mutation: { type: 'upsert', command: updated }
    })
    const saved =
      response.result?.terminalQuickCommands.find((item) => item.id === id) ?? updated
    printResult(
      ctx,
      { quickCommand: saved },
      () => `Updated Quick Command ${saved.id}: ${saved.label}`
    )
  },

  'quick-command rm': async (ctx) => {
    const id = getRequiredNonBlankStringFlag(ctx.flags, 'id')
    const commands = await fetchQuickCommands(ctx)
    findQuickCommandById(commands, id)
    await ctx.client.call('settings.updateTerminalQuickCommands', {
      mutation: { type: 'delete', id }
    })
    printResult(ctx, { deleted: true, id }, () => `Removed Quick Command ${id}`)
  }
}
