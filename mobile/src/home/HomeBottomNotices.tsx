import type { ComponentProps } from 'react'
import { useRouteHandoff } from '../navigation/route-handoff'
import { newWorkspaceOverlayHref } from '../new-workspace/new-workspace-overlay-route'
import { SentWorkspaceCards } from '../new-workspace/sent/SentWorkspaceCards'
import { BotOpeningToast } from './bots/BotOpeningToast'

/** What floats over Home's bars on every tab: workspaces being made, and the toast above them. */
export function HomeBottomNotices({
  bottomInset,
  ...toast
}: ComponentProps<typeof BotOpeningToast>) {
  const router = useRouteHandoff()
  return (
    <SentWorkspaceCards
      bottomInset={bottomInset}
      onOpen={(href) => router.push(href)}
      onEdit={(hostId) => router.push(newWorkspaceOverlayHref([hostId]))}
    >
      {(toastInset) => <BotOpeningToast {...toast} bottomInset={toastInset} />}
    </SentWorkspaceCards>
  )
}
