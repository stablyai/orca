// `orca bot projects` / `bot project link|unlink` / `bot backup` / `bot restore`: a bot's linked
// Folder Projects and its portable definition in a user-chosen directory.
import type { BotLinkedProjectView } from '#shared/bots/projects/bot-linked-projects'
import { BOT_AGENTS, isBotAgent } from '#shared/bot-types'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { callerChat } from '../automations/automation-caller-chat'
import {
  getPresentStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

type BotProjectsResult = {
  botId: string
  botName: string
  projects: BotLinkedProjectView[]
}

function formatFolderLine(folder: BotLinkedProjectView['folders'][number]): string {
  const worker = folder.workspaceSelector
    ? `  worker: ${folder.workspaceSelector}`
    : folder.kind === 'folder'
      ? '  (no reusable worker workspace)'
      : ''
  return `    ${folder.displayName}: ${folder.path}${worker}`
}

function formatBotLinkedProjects(result: BotProjectsResult): string {
  const lines = [`Linked Folder Projects for ${result.botName}:`]
  if (result.projects.length === 0) {
    lines.push(
      `  None. Link one in Orca bot settings or \`orca bot project link <project> --bot ${JSON.stringify(result.botName)}\`.`
    )
    return lines.join('\n')
  }
  for (const project of result.projects) {
    if (project.status === 'unresolved') {
      const saved = project.savedFolders.map((folder) => folder.path).join(', ')
      const botSelector = JSON.stringify(result.botName)
      lines.push(
        `  ${project.displayName}  ${project.projectId}  unresolved${saved ? ` (was ${saved})` : ''} — relink in Orca bot settings, or remove it with \`orca bot project unlink ${JSON.stringify(project.projectId)} --bot ${botSelector}\` then link its replacement with \`orca bot project link <project> --bot ${botSelector}\``
      )
      continue
    }
    lines.push(`  ${project.displayName}  ${project.projectId}`)
    if (project.folders.length === 0) {
      lines.push('    (no folders registered on this computer)')
    }
    for (const folder of project.folders) {
      lines.push(formatFolderLine(folder))
    }
  }
  return lines.join('\n')
}

function formatProjectList(projects: readonly BotLinkedProjectView[]): string {
  if (projects.length === 0) {
    return 'No linked Folder Projects.'
  }
  return projects
    .map((project) => {
      if (project.status === 'unresolved') {
        return `${project.displayName} (unresolved)`
      }
      const folders = project.folders.map((folder) => folder.path).join(', ') || 'no folders'
      return `${project.displayName} (${folders})`
    })
    .join(', ')
}

async function targetBotId(
  context: Pick<HandlerContext, 'client' | 'flags'>
): Promise<string | undefined> {
  const selector = getPresentStringFlag(context.flags, 'bot')
  if (selector) {
    return (await findBot(context.client, selector)).id
  }
  if (!callerChat().callerSessionId) {
    return undefined
  }
  const roster = await callBots(context.client, 'bots.roster', {
    ...callerChat(),
    withoutChats: true
  })
  return roster.result.bots.find((entry) => entry.self)?.id
}

async function requiredBotId(context: HandlerContext): Promise<string> {
  const botId = await targetBotId(context)
  if (!botId) {
    throw new RuntimeClientError('invalid_argument', 'Pass --bot <name>.')
  }
  return botId
}

function hostPath(context: Pick<HandlerContext, 'client' | 'cwd'>, path: string): string {
  return context.client.isRemote ? path : resolveCallerFilePath(path, context.cwd)
}

export const BOT_PROJECT_HANDLERS: Record<string, CommandHandler> = {
  'bot projects': async (context) => {
    const { client, json } = context
    const botId = await targetBotId(context)
    const result = await callBots(client, 'bots.linkedProjects', {
      ...callerChat(),
      ...(botId ? { botId } : {})
    })
    printResult(result, json, formatBotLinkedProjects)
  },
  'bot project link': async (context) => {
    const { client, flags, json } = context
    const project = getRequiredStringFlag(flags, 'project')
    const botId = await targetBotId(context)
    const result = await callBots(client, 'bots.linkedProject.link', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      project
    })
    printResult(result, json, ({ bot, projects }) => {
      const linked = projects.at(-1)
      return `Linked ${linked?.displayName ?? project} to ${bot.name}. ${projects.length} linked Folder Project${projects.length === 1 ? '' : 's'}:\n${formatBotLinkedProjects(
        {
          botId: bot.id,
          botName: bot.name,
          projects
        }
      )}`
    })
  },
  'bot project unlink': async (context) => {
    const { client, flags, json } = context
    const project = getRequiredStringFlag(flags, 'project')
    const botId = await targetBotId(context)
    const result = await callBots(client, 'bots.linkedProject.unlink', {
      ...callerChat(),
      ...(botId ? { botId } : {}),
      project
    })
    printResult(result, json, ({ bot, projects }) => {
      return `Removed ${project} from ${bot.name}. ${formatProjectList(projects)}`
    })
  },
  'bot backup': async (context) => {
    const { client, flags, json } = context
    const botId = await requiredBotId(context)
    const directory = hostPath(context, getRequiredStringFlag(flags, 'to'))
    const skills = getRepeatedStringFlag(flags, 'skill')
    const memory = getRepeatedStringFlag(flags, 'memory')
    const result = await callBots(client, 'bots.definition.export', {
      botId,
      directory,
      ...(skills.length > 0 ? { skills } : {}),
      ...(memory.length > 0 ? { memory } : {})
    })
    printResult(result, json, (value) => {
      return `Saved to ${value.filePath} (${value.skills.length} skill${value.skills.length === 1 ? '' : 's'}, ${value.memory.length} memor${value.memory.length === 1 ? 'y' : 'ies'}, ${value.projectCount} linked project${value.projectCount === 1 ? '' : 's'}).`
    })
  },
  'bot restore': async (context) => {
    const { client, flags, json } = context
    const filePath = hostPath(context, getRequiredStringFlag(flags, 'file'))
    const agent = getPresentStringFlag(flags, 'agent')
    if (agent !== undefined && !isBotAgent(agent)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--agent is one of: ${BOT_AGENTS.join(', ')}`
      )
    }
    const result = await callBots(client, 'bots.definition.restore', {
      filePath,
      ...(agent ? { agent } : {})
    })
    printResult(result, json, (value) => {
      const lines = [
        `Restored ${value.bot.name} (${value.bot.id}).`,
        `Skills: ${value.restored.skills.length > 0 ? value.restored.skills.join(', ') : 'none'}.`,
        `Memory: ${value.restored.memory.length > 0 ? value.restored.memory.join(', ') : 'none'}.`,
        `Linked Folder Projects: ${formatProjectList(value.projects)}.`
      ]
      const unresolved = value.projects.filter((project) => project.status === 'unresolved')
      if (unresolved.length > 0) {
        const botSelector = JSON.stringify(value.bot.name)
        lines.push(
          `Unresolved here: ${unresolved.map((project) => `${project.displayName} (${project.projectId})`).join(', ')}. Register those Folder Projects, remove each old link with \`orca bot project unlink <project-id> --bot ${botSelector}\`, then link its replacement with \`orca bot project link <project> --bot ${botSelector}\`.`
        )
      }
      return lines.join('\n')
    })
  }
}
