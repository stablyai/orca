import { useSyncExternalStore, type ComponentProps } from 'react'
import { askApp } from '../mobile-web-shell/bridge/app-page/page-app-settings'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { useRouteHandoff } from '../navigation/route-handoff'
import { newWorkspaceOverlayHref } from '../new-workspace/new-workspace-overlay-route'
import { SentWorkspaceCards } from '../new-workspace/sent/SentWorkspaceCards'
import { BotOpeningToast } from './bots/BotOpeningToast'

const never = (): (() => void) => () => {}

/** The app's launcher sends the workspaces, so the app says what became of them. */
export function HomeBottomNotices({
  bottomInset,
  ...toast
}: ComponentProps<typeof BotOpeningToast>) {
  const router = useRouteHandoff()
  const computers = readPageComputers()
  const sent = useSyncExternalStore(
    computers?.onFacts ?? never,
    () => computers?.facts().sentWorkspaces
  )
  return (
    <SentWorkspaceCards
      bottomInset={bottomInset}
      sent={sent}
      onOpen={(href) => router.push(href)}
      onEdit={(hostId) => router.push(newWorkspaceOverlayHref([hostId]))}
      onDismiss={(id) =>
        void askApp({ action: 'dismiss-sent-workspace', id }).catch(() => undefined)
      }
    >
      {(toastInset) => <BotOpeningToast {...toast} bottomInset={toastInset} />}
    </SentWorkspaceCards>
  )
}
