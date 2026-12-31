import { useEffect, useMemo, useState } from 'react'
import {
  applyMentionSuggestion,
  deriveComposerAutocomplete,
  isSkillPickerTriggered
} from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { applyPickerSuggestion } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-triggers'
import { isNativeChatCommandPosition } from '../../../../../../src/shared/native-chat/input/commands/native-chat-side-chat-command'
import { markdownReturnEdit } from '../../../../../../src/shared/native-chat/input/composer/native-chat-markdown-line-edits'
import {
  structuredAgentSessionModePickDraft,
  structuredAgentSessionPickEntersGoalMode
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-goal-mode'
import {
  agentSessionInteractionCommand,
  type AgentSessionInteractionMode
} from '../../../../../../src/shared/agent-session/options/permissions/agent-session-interaction-mode'
import type { NativeChatSkillDiscoverySnapshot } from '../../../../../../src/shared/native-chat/input/composer/native-chat-picker-items'
import {
  boundedMenuItems,
  draftAfterSkillEdit,
  fileOnlyMentionRows,
  narrowedMenuItems,
  mobileLeadingSkill,
  mobileComposerSkillTokens,
  openFileMenuEdit,
  roomMentionRows,
  type MobileComposerStructuredCatalog
} from './mobile-native-chat-composer-menu'
import {
  isMentionBotRow,
  type ComposerMenuRow,
  type ComposerRoomMention
} from './MobileNativeChatComposerMenu'
import type { SlashCommandSuggestion } from '../../../../../../src/shared/native-chat/input/commands/native-chat-slash-commands'
import { botGroupMentionToken } from '../../../../../../src/shared/bots/groups/bot-group-reply-address'
import { useBotMentionField } from './mobile-native-chat-bot-mention-display'
import { useMobileNativeChatMentionBotMenu } from './use-mobile-native-chat-mention-bot-menu'
import type { MentionBots } from './use-mobile-native-chat-mention-bots'
import { useMobileNativeChatComposerCatalog } from './use-mobile-native-chat-composer-catalog'

const NO_COMMANDS: readonly SlashCommandSuggestion[] = []
/** Opening the menu from the + sheet narrows it to what that row named. */
type MenuKind = 'skill' | 'command'

// Keep a picked skill’s leading token atomic in both draft text and field rendering.
export function useMobileNativeChatComposerMenu(input: {
  value: string
  skillOrigin?: string | null
  /** The images its `[Image #N]` name, and the draft they are in. */
  attached?: { draft: string | null | undefined; images: readonly { id: string }[] }
  onChangeText: (text: string) => void
  agent: string | null
  /** Undefined on a terminal-backed chat. */
  structuredCatalog: MobileComposerStructuredCatalog | undefined
  filePaths: readonly string[]
  /** Set in a room: `@` lists these members instead of files. */
  roomMentions?: readonly ComposerRoomMention[]
  /** Outside a room, `@` lists the chat's host's bots above the files. */
  mentionBots?: MentionBots
  onNeedFiles?: (query: string) => void
  focused?: boolean
  /** How a picked file is written when the chat runs in a workspace sub-folder. */
  fileReference?: (path: string) => string | undefined
  skillDiscovery?: NativeChatSkillDiscoverySnapshot
  onNeedSkills?: () => void
  /** The `/` menu opened; the session's list may have changed since it was read. */
  onSlashMenuOpen?: () => void
  onSlashMenuDemand?: (open: boolean) => void
  /** A picked skill; a send carries its file while its token stays, and treats a leading one as chat. */
  onPickSkill?: (skill: Extract<ComposerMenuRow, { kind: 'skill' }>, atCommand: boolean) => void
  /** A command pick outranks an earlier skill pick of the same token. */
  onPickCommand?: (token: string) => void
  editing?: boolean
  interactionModeSupported?: boolean
  admitsInteractionMode?: (mode: AgentSessionInteractionMode) => boolean
  onPickInteractionMode?: (mode: AgentSessionInteractionMode) => void
  refuseCommand?: (text: string) => boolean
  /** `/` lists skills only: the text goes somewhere no chat command acts on. */
  skillsOnly?: boolean
  /** Picking `/goal` enters goal mode instead of inserting the command; an edit has no goal mode. */
  goalMode?: { hostSetsGoals: boolean; enter?: () => void }
  /** The field's text after an edit, without hidden characters the edit put in (a paste). */
  stripFieldEdit?: (before: string, after: string) => string
  focusField: () => void
}) {
  const { value, onChangeText, agent, structuredCatalog, filePaths, roomMentions, skillDiscovery } =
    input
  const field = useBotMentionField(value, input.attached, roomMentions)
  const { cursor, place: placeCaret } = field
  const [menuKind, setMenuKind] = useState<MenuKind | null>(null)

  const { catalog, acceptsCommandText } = useMobileNativeChatComposerCatalog({
    agent,
    structuredCatalog,
    skillDiscovery,
    editing: input.editing,
    interactionModeSupported: input.interactionModeSupported,
    hostSetsGoals: input.goalMode?.hostSetsGoals
  })
  const skillTokens = useMemo(() => mobileComposerSkillTokens(catalog), [catalog])
  const skillToken = mobileLeadingSkill(value, skillTokens, catalog, input.skillOrigin)
  const setDraft = (next: string): void => {
    if (!next.startsWith('/')) {
      setMenuKind(null)
    }
    onChangeText(next)
  }
  const onFieldChange = (typed: string): void => {
    // Phones have no paste event, so every field edit is read for what it put in.
    const shown = input.stripFieldEdit?.(field.display.text, typed) ?? typed
    const edit = field.edit(shown)
    // Return continues a list or keeps a code line's indent, as Shift+Enter does on desktop.
    const markdown = markdownReturnEdit(value, edit.draft, cursor)
    if (markdown) {
      setDraft(markdown.text)
      placeCaret(markdown.caret)
      return
    }
    const draft = skillToken ? draftAfterSkillEdit(value, edit.draft, skillToken) : edit.draft
    setDraft(draft)
    const caret = draft !== edit.draft ? 0 : edit.caret
    if (caret !== null) {
      placeCaret(caret)
    }
  }

  const botMenu = useMobileNativeChatMentionBotMenu(input.mentionBots)
  // Triggers read only the text before the caret, so edits after it rebuild nothing.
  const beforeCaret = value.slice(0, cursor)
  const fileOnlyActive = botMenu.isFileOnlyActive(beforeCaret)
  const autocomplete = useMemo(
    () =>
      deriveComposerAutocomplete(
        beforeCaret,
        beforeCaret.length,
        input.skillsOnly ? NO_COMMANDS : catalog.commands,
        catalog.discovery.skills,
        catalog.profile,
        catalog.discovery,
        null,
        catalog.sessionSkills,
        acceptsCommandText,
        fileOnlyActive ? undefined : botMenu.nameMatches
      ),
    [
      beforeCaret,
      catalog,
      acceptsCommandText,
      input.skillsOnly,
      fileOnlyActive,
      botMenu.nameMatches
    ]
  )
  const mention = autocomplete.mode === 'mention' ? autocomplete : null
  const isFileOnlyMention = botMenu.isFileOnlyMention(mention)
  const drillOpen = mention !== null && !isFileOnlyMention && botMenu.isDrillOpen(mention)
  useEffect(() => botMenu.follow(mention, beforeCaret), [botMenu.follow, mention, beforeCaret])
  const rows = useMemo<ComposerMenuRow[]>(() => {
    if (autocomplete.mode === 'mention' && roomMentions) {
      return roomMentionRows(roomMentions, autocomplete.query)
    }
    if (autocomplete.mode === 'mention') {
      return isFileOnlyMention
        ? fileOnlyMentionRows(filePaths)
        : botMenu.listed(autocomplete, filePaths)
    }
    if (autocomplete.mode !== 'slash') {
      return []
    }
    return narrowedMenuItems(boundedMenuItems(autocomplete.items), menuKind)
  }, [autocomplete, filePaths, isFileOnlyMention, menuKind, roomMentions, botMenu.listed])

  const { onNeedFiles, onNeedSkills, onSlashMenuOpen, onSlashMenuDemand } = input
  // Scan disk skills only once a token needs them, as desktop does.
  const skillsTriggered = isSkillPickerTriggered(beforeCaret, catalog.profile)
  // A restored draft's leading skill was never typed here, yet its chip needs the catalog too.
  const leadingSkillTriggered = isSkillPickerTriggered(
    value.split(' ', 1)[0] ?? '',
    catalog.profile
  )
  // Each caret trigger still re-asks, so reopening the menu retries a failed scan.
  useEffect(
    () => void ((skillsTriggered || leadingSkillTriggered) && onNeedSkills?.()),
    [onNeedSkills, skillsTriggered, leadingSkillTriggered]
  )
  const botsOpen = mention !== null && !roomMentions && !isFileOnlyMention && !drillOpen
  useEffect(() => input.mentionBots?.opened?.(botsOpen), [input.mentionBots, botsOpen])
  const mentionQuery =
    mention && !roomMentions ? botMenu.fileQuery(mention, isFileOnlyMention) : null
  useEffect(
    () => void (mentionQuery !== null && onNeedFiles?.(mentionQuery)),
    [onNeedFiles, mentionQuery]
  )
  // Asked for ahead of the `@`, which then lists files on the same key.
  const readiesFiles = input.focused === true && mentionQuery === null && !roomMentions
  useEffect(() => void (readiesFiles && onNeedFiles?.('')), [onNeedFiles, readiesFiles])
  const slashOpen = autocomplete.mode === 'slash'
  useEffect(() => void (slashOpen && onSlashMenuOpen?.()), [onSlashMenuOpen, slashOpen])

  useEffect(() => {
    onSlashMenuDemand?.(slashOpen)
    return () => onSlashMenuDemand?.(false)
  }, [onSlashMenuDemand, slashOpen])

  const pick = (row: ComposerMenuRow): void => {
    if (autocomplete.mode === 'none' || (row.kind === 'skill' && row.unavailableReason)) {
      return
    }
    if (row.kind === 'command' && input.refuseCommand?.(row.token)) {
      return
    }
    if (row.kind === 'command' && (row.orcaOwned || agent === 'codex')) {
      input.onPickCommand?.(row.token)
    }
    const enterGoalMode = input.goalMode?.enter
    const changeMode = input.onPickInteractionMode
    const mode =
      !input.editing &&
      structuredCatalog &&
      input.interactionModeSupported &&
      row.kind === 'command' &&
      row.orcaOwned
        ? agentSessionInteractionCommand(agent ?? '', row.token)
        : null
    const modeDraft =
      mode !== null && row.kind === 'command'
        ? structuredAgentSessionModePickDraft(value, cursor, row)
        : null
    if (mode !== null && (!modeDraft || !changeMode || !input.admitsInteractionMode?.(mode))) {
      input.focusField()
      return
    }
    setMenuKind(null)
    botMenu.clearFileOnly()
    // Restore page field focus after a menu tap so typing continues at the inserted pick.
    input.focusField()
    if (isMentionBotRow(row)) {
      const botToken = botMenu.pick(row, mention)
      if (botToken !== null) {
        const next = applyMentionSuggestion(value, cursor, '', botToken, botMenu.nameMatches)
        setDraft(next.draft)
        placeCaret(next.caret)
      }
      return
    }
    if (row.kind === 'file' || row.kind === 'member') {
      const name = row.kind === 'file' ? row.path : row.name
      const token = row.kind === 'file' ? input.fileReference?.(name) : botGroupMentionToken(name)
      const next = applyMentionSuggestion(value, cursor, name, token)
      setDraft(next.draft)
      placeCaret(next.caret)
      return
    }
    if (
      mode !== null ||
      (enterGoalMode &&
        structuredAgentSessionPickEntersGoalMode(row, input.goalMode?.hostSetsGoals === true))
    ) {
      const next = modeDraft ?? structuredAgentSessionModePickDraft(value, cursor, row)
      if (!next) {
        return
      }
      if (mode !== null) {
        changeMode?.(mode)
      }
      setDraft(next.draft)
      placeCaret(next.caret)
      if (mode === null) {
        enterGoalMode?.()
      }
      return
    }
    const next = applyPickerSuggestion(value, cursor, row)
    // A skill at the start becomes the leading chip; mid-prompt it stays plain text like desktop.
    const leadingSkill =
      row.kind === 'skill' && next.insertedToken && next.caret === row.token.length + 1
    setDraft(leadingSkill ? `${row.token} ${next.draft.slice(next.caret).trimStart()}` : next.draft)
    if (row.kind === 'skill' && next.insertedToken) {
      const at = isNativeChatCommandPosition(next.draft, next.caret - next.insertedToken.length - 1)
      input.onPickSkill?.(row, at)
    }
    placeCaret(next.caret)
  }

  const openSlashMenu = (kind: MenuKind): void => {
    const rest = (skillToken ? value.slice(skillToken.length + 1) : value).trimStart()
    onChangeText(rest ? `/ ${rest}` : '/')
    setMenuKind(kind)
    placeCaret(1)
    input.focusField()
  }

  const openFileMenu = (): void => {
    const next = openFileMenuEdit(value, cursor)
    botMenu.openFileOnly(next.triggerKey)
    setDraft(next.draft)
    placeCaret(next.caret)
    input.focusField()
  }

  const acceptSuggestion = (suggestion: string): void => {
    const clean = input.stripFieldEdit?.('', suggestion) ?? suggestion
    if (clean !== '') {
      onFieldChange(clean)
      placeCaret(clean.length)
    }
    input.focusField()
  }

  return {
    onFieldChange,
    /** This chat's own commands, which the + sheet reads for /compact and /goal. */
    commands: catalog.commands,
    skillToken,
    catalog,
    skillCount: skillTokens.size,
    rows,
    submit: () => {
      const row = rows.find(
        (item) =>
          !(item.kind === 'skill' && item.unavailableReason) &&
          !(item.kind === 'bot' && item.bot.paused)
      )
      if (row) {
        pick(row)
      }
      return rows.length > 0
    },
    pick,
    openSlashMenu,
    openFileMenu,
    acceptSuggestion,
    openBotChats: (row: Extract<ComposerMenuRow, { kind: 'bot' }>) => {
      botMenu.openChats(row, mention)
      input.focusField()
    },
    display: field.display,
    pendingSelection: field.pendingSelection,
    dictationAnchor: field.anchor,
    placeCaret,
    onSelectionChange: field.onSelectionChange,
    resetCursor: field.resetCursor
  }
}
