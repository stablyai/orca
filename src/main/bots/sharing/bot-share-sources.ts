// What a bot could share, read from its record, home and automations: the parts a Share dialog offers,
// and the ones that never go out.
import { readdir, readFile, realpath } from 'node:fs/promises'
import { basename, relative, sep } from 'node:path'
import {
  hasAutomationSchedule,
  isConnectorTrigger,
  isLocalChatTrigger,
  type LocalChatEventSource
} from '../../../shared/automation-event-triggers'
import { isGoogleTrigger } from '../../../shared/automation-google-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  BOT_AVATAR_FILE,
  isBotAvatarImage,
  isUploadAvatar,
  parseBotAvatar
} from '../../../shared/bot-avatar'
import { soulDescription } from '../../../shared/bot-soul'
import type { BotToolServer } from '../../../shared/bot-tools'
import { botLinearWorkspaces, botSlackApps, type Bot } from '../../../shared/bot-types'
import {
  BOT_PACKAGE_PURPOSE_MAX,
  BOT_PACKAGE_SCHEDULES_MAX,
  botPackageResults,
  packagedMascotLook,
  type BotPackageConnector,
  type BotPackageV1,
  type BotShareLeftOut
} from '../../../shared/bots/sharing/bot-package'
import { COMPOSIO_SESSION_MCP_URL } from '#shared/composio/composio-apps'
import type { Repo } from '../../../shared/repository/repo-types'
import { assertBotHomePresent, botHomeFolder } from '../workspaces/bot-home'
import { wslBridgeOfflineDistroOfPath } from '../../wsl/host-lifecycle/wsl-bridge-offline'
import { localSkillProjects } from '../skills/bot-skill-projects'
import { ownPath, validPartName, type Home } from './bot-share-own-path'
import { readShareSkills, type BotShareSkill } from './bot-share-skills'
import {
  skillsSessionKey,
  type BotShareSkillListing,
  type BotShareSkillsRead
} from './bot-share-skill-reads'
import { botToolCredentialHeaderNames } from '../tools/bot-tool-credentials'
import { botToolsPath, readBotToolServers } from '../tools/bot-tools-file'
import { landingLine } from './bot-package-transport'
import { stripPngMetadata } from './png-metadata-strip'
import { InvalidArgumentError } from '../../runtime/rpc/core'

/** Everything the bot could share, before the owner picks. */
export type BotShareable = {
  soul: string
  purpose: string
  avatar: BotPackageV1['avatar']
  avatarImage: Buffer | null
  skills: BotShareSkill[]
  tools: BotPackageV1['tools']
  schedules: (BotPackageV1['schedules'][number] & { automationId: string })[]
  eventSuggestions: (BotPackageV1['eventSuggestions'][number] & { automationId: string })[]
  memory: { topic: string; path: string }[]
  /** Parts that never go out, and why ("Command · not shared"). */
  leftOut: BotShareLeftOut[]
  connectors: BotPackageConnector[]
}

/** `.orca/bot-tools.json`, as the tools file module names it. */
const BOT_TOOLS_FILE_SEGMENTS = relative('home', botToolsPath('home')).split(sep)

const SHARE_SOUL_MISSING = "SOUL.md is missing or is a link; Orca shares only the bot's own files."

/** An HTTP tool's address without its sign-in part, query or fragment; the path stays. */
function shareableToolUrl(url: string): string {
  const parsed = new URL(url)
  parsed.username = ''
  parsed.password = ''
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString()
}

function readTools(
  servers: readonly BotToolServer[],
  home: string,
  leftOut: BotShareable['leftOut']
): BotShareable['tools'] {
  return servers.flatMap((server, index) => {
    if (!('url' in server)) {
      leftOut.push({ kind: 'tool', name: server.name, why: 'command' })
      return []
    }
    const headerNames = server.credential
      ? botToolCredentialHeaderNames(home, server.credential)
      : Object.keys(server.headers ?? {})
    return [
      {
        id: `t${index + 1}`,
        name: server.name,
        url: shareableToolUrl(server.url),
        headerNames: [...new Set(headerNames)].sort()
      }
    ]
  })
}

// A copy's reader knows no Teams rules yet, nor this computer's own chat apps.
const isLeftOutOfCopies = <Rule extends { source: string }>(
  rule: Rule
): rule is Extract<Rule, { source: LocalChatEventSource | 'teams' }> =>
  isLocalChatTrigger(rule) || rule.source === 'teams'

function readAutomations(
  bot: Bot,
  automations: readonly Automation[],
  leftOut: BotShareable['leftOut']
): Pick<BotShareable, 'schedules' | 'eventSuggestions'> {
  // One made for somebody else is theirs, not the sharer's to pass on. Those with no event come first, so
  // the limit drops the schedules whose event still goes out.
  const own = automations
    .filter(
      ({ bot: target, once }) => target?.botId === bot.id && !target.home && !target.isFor && !once
    )
    .sort((left, right) => Number(!!left.on?.length) - Number(!!right.on?.length))
  const schedules: BotShareable['schedules'] = []
  const eventSuggestions: BotShareable['eventSuggestions'] = []
  for (const automation of own) {
    const results = botPackageResults(automation.bot?.resultsTo ?? 'chat')
    if (hasAutomationSchedule(automation)) {
      schedules.push({
        automationId: automation.id,
        id: `s${schedules.length + 1}`,
        name: automation.name,
        prompt: automation.prompt,
        rrule: automation.rrule,
        ...(automation.timezoneExplicit ? { timezone: automation.timezone } : {}),
        results: results === 'thread' ? 'chat' : results
      })
    }
    const on = automation.on ?? []
    if (on.length > 0 && on.every(isLeftOutOfCopies)) {
      leftOut.push({ kind: 'automation', name: automation.name, why: 'event' })
    }
    for (const trigger of on) {
      if (isLeftOutOfCopies(trigger)) {
        continue
      }
      if (!isConnectorTrigger(trigger) && !isGoogleTrigger(trigger)) {
        leftOut.push({ kind: 'automation', name: automation.name, why: 'webhook' })
        continue
      }
      const textContains = 'textContains' in trigger ? trigger.textContains : undefined
      eventSuggestions.push({
        automationId: automation.id,
        id: `e${eventSuggestions.length + 1}`,
        name: automation.name,
        prompt: automation.prompt,
        source: trigger.source,
        event: trigger.event,
        ...(textContains ? { textContains } : {}),
        results
      })
    }
  }
  for (const { name } of schedules.splice(BOT_PACKAGE_SCHEDULES_MAX)) {
    leftOut.push({ kind: 'automation', name, why: 'schedule-limit' })
  }
  return { schedules, eventSuggestions }
}

async function readMemory(
  home: Home,
  leftOut: BotShareable['leftOut']
): Promise<BotShareable['memory']> {
  const folder = await ownPath(home, 'memory')
  if (folder === 'linked') {
    leftOut.push({ kind: 'memory', name: 'memory', why: 'linked' })
  }
  if (folder === null || folder === 'linked') {
    return []
  }
  const entries = await readdir(folder.own, { withFileTypes: true })
  const notes = await Promise.all(
    entries
      .filter((entry) => entry.name.endsWith('.md') && (entry.isFile() || entry.isSymbolicLink()))
      .map(async (entry) => ({
        topic: entry.name.slice(0, -'.md'.length),
        path: await ownPath(home, 'memory', entry.name)
      }))
  )
  return notes
    .flatMap(({ topic, path }) => {
      // Notes an import brought in are the old app's, never the sharer's to pass on.
      const why =
        path === 'linked'
          ? 'linked'
          : topic.startsWith('imported-')
            ? 'imported'
            : validPartName(topic)
              ? null
              : 'name'
      if (why || path === null || path === 'linked') {
        leftOut.push({ kind: 'memory', name: topic, why: why ?? 'missing' })
        return []
      }
      return [{ topic, path: path.own }]
    })
    .sort((left, right) => left.topic.localeCompare(right.topic, 'en-US'))
}

/** The bot's tools file, read only when neither it nor `.orca` is a link. */
async function readOwnToolServers(
  home: Home,
  leftOut: BotShareable['leftOut']
): Promise<BotToolServer[]> {
  const file = await ownPath(home, ...BOT_TOOLS_FILE_SEGMENTS)
  if (file === 'linked') {
    leftOut.push({ kind: 'tool', name: BOT_TOOLS_FILE_SEGMENTS.join('/'), why: 'linked' })
  }
  return file === null || file === 'linked' ? [] : readBotToolServers(home.path)
}

async function readAvatar(
  bot: Bot,
  home: Home,
  leftOut: BotShareable['leftOut']
): Promise<Pick<BotShareable, 'avatar' | 'avatarImage'>> {
  const avatar = parseBotAvatar(bot.avatar)
  if (avatar?.kind === 'mascot') {
    return { avatar: { mascot: avatar.id, ...packagedMascotLook(bot) }, avatarImage: null }
  }
  if (avatar?.kind === 'upload' && isUploadAvatar(bot.avatar)) {
    const path = await ownPath(home, BOT_AVATAR_FILE)
    const png = path && path !== 'linked' ? await readFile(path.own).catch(() => null) : null
    const stripped = png && isBotAvatarImage(png) ? stripPngMetadata(png) : null
    if (stripped) {
      return { avatar: { image: BOT_AVATAR_FILE }, avatarImage: stripped }
    }
    leftOut.push({
      kind: 'avatar',
      name: BOT_AVATAR_FILE,
      why: path === 'linked' ? 'linked' : 'invalid'
    })
  }
  return { avatar: undefined, avatarImage: null }
}

/** The accounts a copy needs: what the bot is connected to, what its automations post to or listen
 *  on, and Composio for its tool. */
export function deriveConnectors(
  bot: Bot,
  parts: Pick<BotShareable, 'tools' | 'schedules' | 'eventSuggestions'>
): BotPackageConnector[] {
  const kinds = new Set<BotPackageConnector>()
  const connected: [boolean, BotPackageConnector][] = [
    [botSlackApps(bot).length > 0, 'slack'],
    [botLinearWorkspaces(bot).length > 0, 'linear'],
    [bot.github !== null, 'github'],
    [bot.google === true, 'google'],
    [parts.tools.some((tool) => COMPOSIO_SESSION_MCP_URL.test(tool.url)), 'composio']
  ]
  for (const [on, kind] of connected) {
    if (on) {
      kinds.add(kind)
    }
  }
  for (const { results } of [...parts.schedules, ...parts.eventSuggestions]) {
    if (results === 'slack-channel' || results === 'linear-issue') {
      kinds.add(results === 'slack-channel' ? 'slack' : 'linear')
    }
  }
  for (const { source } of parts.eventSuggestions) {
    kinds.add(source === 'gmail' || source === 'calendar' ? 'google' : source)
  }
  return [...kinds].sort()
}

export async function readBotShareable(
  input: {
    bot: Bot
    /** The bot's home folder; its own by default. */
    home?: string
    automations: readonly Automation[]
    /** The app's projects: the bot's linked ones on this host are skills its chats load too. */
    repos?: readonly Repo[]
  } & BotShareSkillsRead
): Promise<BotShareable> {
  const leftOut: BotShareable['leftOut'] = []
  const homePath = input.home ?? botHomeFolder(input.bot)
  await assertBotHomePresent(homePath)
  const home: Home = { path: homePath, real: await realpath(homePath) }
  const skillProjects = localSkillProjects(input.bot.skillProjects ?? [], input.repos ?? []).map(
    (repo) => ({
      name: repo.displayName.trim() || basename(repo.path).trim() || repo.id,
      path: repo.path
    })
  )
  const soulPath = await ownPath(home, 'SOUL.md')
  if (soulPath === null || soulPath === 'linked') {
    throw new InvalidArgumentError(SHARE_SOUL_MISSING)
  }
  const soul = await readFile(soulPath.own, 'utf8')
  const automationParts = readAutomations(input.bot, input.automations, leftOut)
  const readSkills = async (): Promise<BotShareSkill[]> => {
    // Each project's real folder, resolved once: the listing is read from these folders and kept
    // under them, so a path that now resolves elsewhere reads again, and nothing reads it twice.
    const roots = await Promise.all(
      skillProjects.map(async (project) => ({
        ...project,
        real: wslBridgeOfflineDistroOfPath(project.path)
          ? null
          : await realpath(project.path).catch(() => null)
      }))
    )
    const listSkills = async (signal?: AbortSignal): Promise<BotShareSkillListing> => {
      const skillsLeftOut: BotShareLeftOut[] = []
      const read = await readShareSkills(input.bot, home, skillsLeftOut, roots, signal)
      return { skills: read.skills, leftOut: skillsLeftOut, moved: read.moved }
    }
    const listing = await (input.skillReads && input.session
      ? input.skillReads.read(
          skillsSessionKey(input.bot.id, input.session),
          // A root that could not be resolved may resolve elsewhere next time: never kept.
          roots.some((root) => root.real === null)
            ? null
            : JSON.stringify([input.bot.agent, home.path, home.real, roots]),
          input.reuseSkills === true,
          listSkills,
          input.build
        )
      : listSkills())
    for (const entry of listing.leftOut) {
      leftOut.push(entry)
    }
    return [...listing.skills]
  }
  const [skills, servers, memory, avatar] = await Promise.all([
    readSkills(),
    readOwnToolServers(home, leftOut),
    readMemory(home, leftOut),
    readAvatar(input.bot, home, leftOut)
  ])
  const tools = readTools(servers, homePath, leftOut)
  return {
    soul,
    purpose: landingLine(soulDescription(soul) ?? '', BOT_PACKAGE_PURPOSE_MAX),
    ...avatar,
    skills,
    tools,
    ...automationParts,
    memory,
    leftOut,
    connectors: deriveConnectors(input.bot, { ...automationParts, tools })
  }
}
