import { typedCodexSkill } from '../../../../../../src/shared/native-chat/input/composer/native-chat-typed-skill'
import {
  readMobileNativeChatSkillOrigin,
  recordMobileNativeChatSkillPick
} from '../drafts/mobile-native-chat-draft-store'
import type { AgentSessionConversationCommand } from '../../../../../../src/shared/agent-session/conversation-context/agent-session-conversation-command'
import type { AgentSessionSlashCommand } from '../../../../../../src/shared/agent-session/agent-session-wire'
import {
  getAgentAnsweredNativeChatCommands,
  getNativeChatComposerProfile,
  type NativeChatAgentProfile
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import { nativeChatPickerScannedSkills } from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import {
  buildNativeChatPickerItems,
  type NativeChatPickerItem,
  type NativeChatSkillDiscoverySnapshot
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import {
  nativeChatPickerCommands,
  nativeChatSessionSkills
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-skill-visibility'
import type {
  NativeChatSessionSkill,
  SlashCommandSuggestion
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-slash-commands'
import { structuredSessionSlashCommands } from '../../../../../../src/shared/agent-session/view/structured-agent-session-slash-menu'
import {
  NATIVE_CHAT_RESUME_COMMAND,
  withNativeChatOrcaCommands
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-orca-commands'
import {
  isNativeChatSideChatCommand,
  withNativeChatSideChatCommands
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-side-chat-command'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { rankNativeChatRoomMembers } from '../../../../../../src/shared/native-chat/input/native-chat-room-mentions'
import type { ComposerMenuRow, ComposerRoomMention } from './MobileNativeChatComposerMenu'
import { localizeMobileStructuredSlashCommands } from './mobile-structured-slash-command-descriptions'

// Why: the menu is a plain ScrollView right above a streaming transcript, so it mounts a bounded
// number of rows; typing narrows the rest.
export const MENU_ROWS_PER_GROUP = 10

export type MobileComposerStructuredCatalog = {
  /** What the session reported for its `/` menu; undefined until read or on an older host. */
  reported: readonly AgentSessionSlashCommand[] | undefined
  /** Undefined until the host reports which conversation commands it runs. */
  conversationCommands: readonly AgentSessionConversationCommand[] | undefined
  compactInstructions?: boolean
  /** `/mcp` opens the chat's MCP tray. */
  mcpPanel?: boolean
  /** `/fork` forks the chat, and `/side` and `/btw` are Orca's, as on desktop. */
  fork?: boolean
  /** `/usage` opens the chat's account usage. */
  accountUsage?: boolean
}

export type MobileComposerCatalog = {
  profile: NativeChatAgentProfile | null
  commands: readonly SlashCommandSuggestion[]
  discovery: NativeChatSkillDiscoverySnapshot
  /** Undefined keeps the host disk scan, as on desktop. */
  sessionSkills: readonly NativeChatSessionSkill[] | undefined
}

const NO_DISCOVERY: NativeChatSkillDiscoverySnapshot = { status: 'ready', skills: [] }

// Structured chats use reported commands/skills; terminal-backed chats keep curated commands.
export function mobileComposerCatalog({
  agent,
  structured,
  discovery = NO_DISCOVERY,
  interactionModeSupported = false,
  t
}: {
  agent: string | null
  structured: MobileComposerStructuredCatalog | undefined
  discovery?: NativeChatSkillDiscoverySnapshot
  interactionModeSupported?: boolean
  t: Translate
}): MobileComposerCatalog {
  if (!agent) {
    return { profile: null, commands: [], discovery: NO_DISCOVERY, sessionSkills: [] }
  }
  const reported = structured?.reported
  const classified = nativeChatPickerCommands(
    agent,
    structured
      ? structuredSessionSlashCommands(agent, structured.conversationCommands, reported, {
          compactInstructions: structured.compactInstructions,
          interactionModeSupported,
          mcpPanel: structured.mcpPanel
        })
      : getAgentAnsweredNativeChatCommands(agent),
    discovery.skills
  )
  const commands = structured
    ? withMobileOrcaCommands(
        localizeMobileStructuredSlashCommands(
          classified,
          t,
          structured.conversationCommands,
          agent
        ),
        structured,
        t
      )
    : classified
  return {
    profile: getNativeChatComposerProfile(agent, Boolean(structured)),
    commands,
    discovery,
    sessionSkills: nativeChatSessionSkills(agent, reported)
  }
}

/** Desktop's Orca rows: `/fork` and `/usage` run here; `/resume`, `/side` and `/btw` say they are desktop-only. */
function withMobileOrcaCommands(
  commands: readonly SlashCommandSuggestion[],
  structured: MobileComposerStructuredCatalog,
  t: Translate
): SlashCommandSuggestion[] {
  const desktopOnly = mobileDesktopOnlyCommandNotice(t)
  const rows = withNativeChatOrcaCommands(commands, {
    resume: desktopOnly,
    ...(structured.accountUsage
      ? {
          usage: t(
            'components.native-chat.usage.description',
            'Show account and usage for this chat'
          )
        }
      : {}),
    ...(structured.fork
      ? {
          fork: t(
            'components.native-chat.fork.commandDescription',
            'Fork this chat from its latest response'
          )
        }
      : {})
  })
  if (!structured.fork) {
    return rows
  }
  const sideRows = withNativeChatSideChatCommands(rows, {
    side: desktopOnly,
    btw: desktopOnly,
    argumentHint: '',
    unavailableReason: desktopOnly
  })
  // Desktop puts its working rows first; rows that only explain themselves go last here.
  const own = sideRows.filter((row) => row.orcaOwned && isNativeChatSideChatCommand(row.name))
  return [...sideRows.filter((row) => !own.includes(row)), ...own]
}

export function mobileDesktopOnlyCommandNotice(t: Translate): string {
  return t('session.orcaCommands.desktopOnly', 'Available in the desktop app')
}

/** Orca commands the phone lists but leaves to the desktop app, never sending them as text. */
export function isMobileDesktopOnlyCommand(
  name: string,
  structured: MobileComposerStructuredCatalog | undefined
): boolean {
  return (
    structured !== undefined &&
    (name === NATIVE_CHAT_RESUME_COMMAND ||
      (structured.fork === true && isNativeChatSideChatCommand(name)))
  )
}

export function mobileComposerSkillTokens(catalog: MobileComposerCatalog): ReadonlySet<string> {
  return new Set(
    buildNativeChatPickerItems(
      catalog.commands,
      nativeChatPickerScannedSkills(catalog.profile, catalog.discovery.skills),
      '',
      catalog.profile?.slashSkillPicker ? '/' : (catalog.profile?.skillPrefix ?? '/'),
      catalog.sessionSkills,
      Infinity,
      '/',
      { slashSkillPicker: catalog.profile?.slashSkillPicker }
    ).flatMap((item) => (item.kind === 'skill' ? [item.token] : []))
  )
}

export function boundedMenuItems(items: readonly NativeChatPickerItem[]): NativeChatPickerItem[] {
  const counts = { command: 0, skill: 0 }
  return items.filter((item) => ++counts[item.kind] <= MENU_ROWS_PER_GROUP)
}

// If narrowing leaves no rows, show all: idle chats may report skills as plain commands.
export function narrowedMenuItems(
  items: NativeChatPickerItem[],
  kind: NativeChatPickerItem['kind'] | null
): NativeChatPickerItem[] {
  const narrowed = kind ? items.filter((item) => item.kind === kind) : []
  return narrowed.length > 0 ? narrowed : items
}

export function recordTypedSkill(
  value: string,
  catalog: MobileComposerCatalog,
  sendSurfaceId: string,
  terminal: boolean
): void {
  if (readMobileNativeChatSkillOrigin(sendSurfaceId)) {
    return
  }
  const skill = typedCodexSkill(
    value,
    catalog.profile,
    catalog.commands,
    catalog.discovery,
    catalog.sessionSkills
  )
  if (skill) {
    recordMobileNativeChatSkillPick(sendSurfaceId, skill, terminal)
  }
}

export function mobileLeadingSkill(
  value: string,
  tokens: ReadonlySet<string>,
  catalog: MobileComposerCatalog,
  origin?: string | null
): string | null {
  const leading = leadingSkillToken(value, tokens)
  return catalog.profile?.slashSkillPicker && leading !== origin ? null : leading
}

export function leadingSkillToken(draft: string, skillTokens: ReadonlySet<string>): string | null {
  const space = draft.indexOf(' ')
  if (space <= 0) {
    return null
  }
  const token = draft.slice(0, space)
  return skillTokens.has(token) ? token : null
}

export function draftAfterSkillEdit(previous: string, next: string, skillToken: string): string {
  const lead = `${skillToken} `
  if (next.startsWith(lead)) {
    return next
  }
  const rest = previous.slice(lead.length)
  return next.length < previous.length && next.endsWith(rest) ? rest : next
}

export function roomMentionRows(
  roomMentions: readonly ComposerRoomMention[],
  query: string
): ComposerMenuRow[] {
  const members = new Map(roomMentions.map((m) => [m.name, m]))
  return rankNativeChatRoomMembers([...members.values()], query)
    .matches.slice(0, MENU_ROWS_PER_GROUP)
    .map(({ name }) => ({
      kind: 'member',
      id: `member:${name}`,
      name,
      icon: members.get(name)?.icon
    }))
}

export const fileOnlyMentionRows = (
  paths: readonly string[]
): { kind: 'file'; id: string; path: string }[] =>
  paths.slice(0, MENU_ROWS_PER_GROUP).map((path) => ({ kind: 'file', id: `file:${path}`, path }))

export function openFileMenuEdit(
  value: string,
  cursor: number
): {
  triggerKey: string
  draft: string
  caret: number
} {
  const before = value.slice(0, cursor)
  const lead = before.length === 0 || /\s$/.test(before) ? '@' : ' @'
  const start = before.length + (lead.startsWith(' ') ? 1 : 0)
  return {
    triggerKey: `@:${start}`,
    draft: before + lead + value.slice(cursor),
    caret: before.length + lead.length
  }
}
