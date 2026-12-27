import { useEffect } from 'react'
import type { MentionBots } from './use-mobile-native-chat-mention-bots'

/** Asks the chat for the lists its open menu needs, and tells it when that menu opens. */
export function useMobileNativeChatComposerMenuRequests(args: {
  input: {
    mentionBots?: MentionBots
    onNeedFiles?: (query: string) => void
    onNeedSkills?: () => void
    onSlashMenuOpen?: () => void
    onSlashMenuDemand?: (open: boolean) => void
  }
  skillsTriggered: boolean
  leadingSkillTriggered: boolean
  botsOpen: boolean
  mentionQuery: string | null
  slashOpen: boolean
}): void {
  const { skillsTriggered, leadingSkillTriggered, botsOpen, mentionQuery, slashOpen } = args
  const { onNeedFiles, onNeedSkills, onSlashMenuOpen, onSlashMenuDemand } = args.input
  // Scan disk skills only once a token needs them, as desktop does.
  // Each caret trigger still re-asks, so reopening the menu retries a failed scan.
  useEffect(
    () => void ((skillsTriggered || leadingSkillTriggered) && onNeedSkills?.()),
    [onNeedSkills, skillsTriggered, leadingSkillTriggered]
  )
  const openedBots = args.input.mentionBots?.opened
  useEffect(() => openedBots?.(botsOpen), [openedBots, botsOpen])
  useEffect(
    () => void (mentionQuery !== null && onNeedFiles?.(mentionQuery)),
    [onNeedFiles, mentionQuery]
  )
  useEffect(() => void (slashOpen && onSlashMenuOpen?.()), [onSlashMenuOpen, slashOpen])

  useEffect(() => {
    onSlashMenuDemand?.(slashOpen)
    return () => onSlashMenuDemand?.(false)
  }, [onSlashMenuDemand, slashOpen])
}
