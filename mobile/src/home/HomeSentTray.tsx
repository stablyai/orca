import type { ReactNode } from 'react'
import { useRouteHandoff } from '../navigation/route-handoff'
import { newWorkspaceOverlayHref } from '../new-workspace/new-workspace-overlay-route'
import { SentWorkspaceTray } from '../new-workspace/sent/SentWorkspaceTray'
import { useHomeSentWorkspaces } from './use-home-sent-workspaces'

/** Home's tray, over the bars of every tab. */
export function HomeSentTray(props: {
  bottomInset: number
  overSearchBar: boolean
  children: (bottomInset: number) => ReactNode
}) {
  const router = useRouteHandoff()
  return (
    <SentWorkspaceTray
      {...props}
      {...useHomeSentWorkspaces()}
      onOpen={(href) => router.push(href)}
      onEdit={(hostId) => router.push(newWorkspaceOverlayHref([hostId]))}
    />
  )
}
