import { useAppStore } from '@/store'
import { useHasBot } from '@/lib/bot-catalog'
import { useHasBotGroup } from '@/lib/bot-group-list'
import { useHasSharedBotRequest } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

/** Whether the sidebar shows the Bots section: once its first-bot card is hidden, only with something to list. */
export function useSidebarBotsSectionShown(enabled: boolean): boolean {
  const cardHidden = useAppStore((s) => s.settings?.botsOnboardingCardHidden === true)
  const watch = enabled && cardHidden
  // Unknown (still reading) stays hidden, so a user without bots never sees the header flash in.
  const hasBot = useHasBot(watch) === true
  // A room kept after its last bot went still needs the section, to be opened or deleted.
  const hasGroup = useHasBotGroup(watch)
  const hasRequest = useHasSharedBotRequest()
  return enabled && (!cardHidden || hasBot || hasGroup || hasRequest)
}
