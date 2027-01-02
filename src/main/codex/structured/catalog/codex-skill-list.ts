import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import { structuredSlashCommands } from '#shared/agent-session/view/structured-agent-session-slash-menu'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  type CodexAppServerRpc,
  CodexAppServerUnsupportedError,
  isCodexMethodNotFoundError
} from '../../app-server/codex-app-server-session'
import { isPlainRecord } from '#shared/validation/plain-record'

export const CODEX_SKILLS_LIST_METHOD = 'skills/list'
export const CODEX_SKILLS_CHANGED_METHOD = 'skills/changed'

/** Older Codex versions retain the client folder scan when skills/list is unsupported. */
export function isCodexSkillsListUnsupported(error: unknown): boolean {
  return (
    isCodexMethodNotFoundError(error) ||
    error instanceof CodexAppServerUnsupportedError ||
    // Older builds refuse it as an unknown request variant (-32600) instead.
    (error instanceof Error &&
      error.message.includes(`unknown variant \`${CODEX_SKILLS_LIST_METHOD}\``))
  )
}

const CODEX_CONVERSATION_COMMANDS = ['clear', 'compact'] as const

/** Reports replace client menus, so include the built-in commands. */
export function codexReportCommandRows(): AgentSessionSlashCommand[] {
  return structuredSlashCommands(CODEX_CONVERSATION_COMMANDS, 'codex').map((command) => ({
    name: command.name,
    kind: 'command',
    ...(command.description ? { description: command.description } : {}),
    ...(command.argumentHint ? { argumentHint: command.argumentHint } : {})
  }))
}

function stringField(value: unknown, key: string): string | undefined {
  const field = isPlainRecord(value) ? value[key] : undefined
  return typeof field === 'string' && field.length > 0 ? field : undefined
}

function arrayField(value: unknown, key: string): unknown[] {
  const field = isPlainRecord(value) ? value[key] : undefined
  return Array.isArray(field) ? field : []
}

export function codexSkillRows(answer: unknown, cwd: string): AgentSessionSlashCommand[] {
  const entries = arrayField(answer, 'data')
  return entrySkillRows(
    entries.find((candidate) => stringField(candidate, 'cwd') === cwd) ?? entries[0]
  )
}

export function codexSkillRowsForCwds(
  answer: unknown,
  cwds: readonly string[]
): AgentSessionSlashCommand[] {
  const entries = arrayField(answer, 'data')
  const commands = cwds.flatMap((cwd) =>
    entrySkillRows(entries.find((candidate) => stringField(candidate, 'cwd') === cwd))
  )
  const byPath = new Map<string, AgentSessionSlashCommand>()
  for (const command of commands) {
    if (command.kind === 'skill' && command.path && !byPath.has(command.path)) {
      byPath.set(command.path, command)
    }
  }
  return [...byPath.values()]
}

export function codexFolderSkillReport(
  answer: unknown,
  cwd: string
): AgentSessionSlashCommand[] | undefined {
  const entry = arrayField(answer, 'data').find(
    (candidate) => stringField(candidate, 'cwd') === cwd
  )
  return entry === undefined ? undefined : [...codexReportCommandRows(), ...entrySkillRows(entry)]
}

function entrySkillRows(entry: unknown): AgentSessionSlashCommand[] {
  return arrayField(entry, 'skills').flatMap((skill): AgentSessionSlashCommand[] => {
    const name = stringField(skill, 'name')
    const path = stringField(skill, 'path')
    if (!name || !path || (isPlainRecord(skill) && skill.enabled === false)) {
      return []
    }
    const ui = isPlainRecord(skill) ? skill.interface : undefined
    const description =
      stringField(ui, 'shortDescription') ??
      stringField(skill, 'shortDescription') ??
      stringField(skill, 'description')
    const reportedName = stringField(ui, 'displayName')
    const displayName = reportedName !== name ? reportedName : undefined
    return [
      {
        name,
        kind: 'skill',
        path,
        ...(displayName ? { displayName } : {}),
        ...(description ? { description } : {})
      }
    ]
  })
}

export async function requestCodexSkillReport(
  connection: Pick<CodexAppServerConnection, 'request'> | CodexAppServerRpc,
  cwds: readonly string[],
  options: { forceReload?: boolean; timeoutMs?: number } = {}
): Promise<{ commands: AgentSessionSlashCommand[]; incomplete: boolean }> {
  const answer = await connection.request(
    CODEX_SKILLS_LIST_METHOD,
    { cwds: [...cwds], ...(options.forceReload ? { forceReload: true } : {}) },
    options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined
  )
  return {
    commands: [...codexReportCommandRows(), ...codexSkillRowsForCwds(answer, cwds)],
    incomplete: arrayField(answer, 'data').some((entry) => arrayField(entry, 'errors').length > 0)
  }
}
