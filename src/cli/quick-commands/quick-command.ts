import { randomUUID } from 'node:crypto'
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
import { readTextOrFileFlag, refuseWhitespaceOnlyText } from '../arguments/command-body-input'
import { getOptionalStringFlag, getRequiredNonBlankStringFlag } from '../arguments/flags'

async function resolveRepoId(ctx: HandlerContext, selector: string): Promise<string> {
  const response = await ctx.client.call('repo.show', { repo: selector })
  const repoId = response.result?.repo?.id
  if (!repoId) {
    throw new RuntimeClientError('not_found', `Repository not found: ${selector}`)
  }
  return repoId
}

async function resolveScopeFlag(
  ctx: HandlerContext,
  fallback?: TerminalQuickCommandScope
): Promise<TerminalQuickCommandScope> {
  const rawScope = getOptionalStringFlag(ctx.flags, 'scope')
  const rawRepo = getOptionalStringFlag(ctx.flags, 'repo')?.trim()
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
  const repoId = rawRepo
    ? await resolveRepoId(ctx, rawRepo)
    : fallback?.type === 'repo'
      ? fallback.repoId
      : undefined
  if (!repoId) {
    throw new RuntimeClientError('invalid_argument', '--repo <selector> is required for --scope repo')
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

async function resolveCommandTextFlag(
  ctx: HandlerContext,
  required: boolean
): Promise<string | undefined> {
  refuseWhitespaceOnlyText(ctx.flags, 'command')
  const text = await readTextOrFileFlag(ctx.flags, ctx.cwd, 'command', required)
  if (text !== undefined && !text.trim()) {
    throw new RuntimeClientError('invalid_argument', 'Missing --command or --command-file')
  }
  return text
}

function formatQuickCommand(command: TerminalQuickCommand): string {
  const scope = getTerminalQuickCommandScope(command)
  const scopeLabel = scope.type === 'repo' ? `repo:${scope.repoId}` : 'global'
  const action = getTerminalQuickCommandAction(command)
  const body = getTerminalQuickCommandBody(command)
  return `${command.id}\t${command.label}\t[${scopeLabel}]\t${action}\t${body}`
}

async function fetchQuickCommandsResponse(ctx: HandlerContext) {
  return ctx.client.call('settings.getTerminalQuickCommands')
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
    const rawRepoFilter = getOptionalStringFlag(ctx.flags, 'repo')?.trim()
    const repoFilter = rawRepoFilter ? await resolveRepoId(ctx, rawRepoFilter) : undefined
    const response = await fetchQuickCommandsResponse(ctx)
    const commands = response.result?.terminalQuickCommands ?? []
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
      { ...response, result: { quickCommands: filtered } },
      ctx.json,
      () =>
        filtered.length === 0
          ? 'No Quick Commands found.'
          : filtered.map(formatQuickCommand).join('\n')
    )
  },

  'quick-command show': async (ctx) => {
    const id = getRequiredNonBlankStringFlag(ctx.flags, 'id')
    const response = await fetchQuickCommandsResponse(ctx)
    const commands = response.result?.terminalQuickCommands ?? []
    const command = findQuickCommandById(commands, id)
    printResult(
      { ...response, result: { quickCommand: command } },
      ctx.json,
      () => formatQuickCommand(command)
    )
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
    const scope = await resolveScopeFlag(ctx)
    const body = (await resolveCommandTextFlag(ctx, true))!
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
      if (ctx.flags.has('agent')) {
        throw new RuntimeClientError(
          'invalid_argument',
          '--agent only applies to agent-prompt Quick Commands (pass --action agent-prompt)'
        )
      }
      const appendEnter = resolveAppendEnterFlag(ctx.flags, true)
      command = { id, label, action: 'terminal-command', command: body, appendEnter, scope }
    }

    const response = await ctx.client.call('settings.updateTerminalQuickCommands', {
      mutation: { type: 'upsert', command }
    })
    const saved =
      response.result?.terminalQuickCommands.find((item) => item.id === id) ?? command
    printResult(
      { ...response, result: { quickCommand: saved } },
      ctx.json,
      () => `Added Quick Command ${saved.id}: ${saved.label}`
    )
  },

  'quick-command edit': async (ctx) => {
    const id = getRequiredNonBlankStringFlag(ctx.flags, 'id')
    const listResponse = await fetchQuickCommandsResponse(ctx)
    const commands = listResponse.result?.terminalQuickCommands ?? []
    const existing = findQuickCommandById(commands, id)

    const label = ctx.flags.has('label')
      ? getRequiredNonBlankStringFlag(ctx.flags, 'label').trim()
      : existing.label
    const scope =
      ctx.flags.has('scope') || ctx.flags.has('repo')
        ? await resolveScopeFlag(ctx, getTerminalQuickCommandScope(existing))
        : getTerminalQuickCommandScope(existing)
    const nextBody = await resolveCommandTextFlag(ctx, false)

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
      { ...response, result: { quickCommand: saved } },
      ctx.json,
      () => `Updated Quick Command ${saved.id}: ${saved.label}`
    )
  },

  'quick-command rm': async (ctx) => {
    const id = getRequiredNonBlankStringFlag(ctx.flags, 'id')
    const listResponse = await fetchQuickCommandsResponse(ctx)
    const commands = listResponse.result?.terminalQuickCommands ?? []
    findQuickCommandById(commands, id)
    const response = await ctx.client.call('settings.updateTerminalQuickCommands', {
      mutation: { type: 'delete', id }
    })
    printResult(
      { ...response, result: { deleted: true, id } },
      ctx.json,
      () => `Removed Quick Command ${id}`
    )
  }
}
