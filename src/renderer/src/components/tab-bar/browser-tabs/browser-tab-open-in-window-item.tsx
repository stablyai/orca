import { AppWindow } from 'lucide-react'
import { ContextMenuItem } from '@/components/ui/context-menu'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import { getBrowserPageRuntimeEnvironmentId } from '../../../../../shared/browser/browser-page-runtime-owner'
import { getBrowserPagesForWorkspace } from '../../browser-pane/assemble-chrome/browser-pane-page-selection'
import { useSshWorkspaceBrowsesThroughHost } from '../../browser-pane/assemble-chrome/profile-routing/use-ssh-workspace-browser-route'
import {
  canPopOutBrowserPage,
  getOpenInSeparateWindowAction
} from '../../browser-pane/popout/browser-page-popout-control'

/** Mounted only while the tab menu is open; hidden for pages that cannot move to their own window. */
export function BrowserTabOpenInWindowItem({
  tab
}: {
  tab: BrowserWorkspace
}): React.JSX.Element | null {
  const t = useTranslate()
  const sshRouted = useSshWorkspaceBrowsesThroughHost(tab.worktreeId)
  const pageId = useAppStore((s) => {
    const pages = getBrowserPagesForWorkspace(s.browserPagesByWorkspace, tab.id)
    const page = pages.find((candidate) => candidate.id === tab.activePageId) ?? pages[0]
    const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(s, tab.worktreeId)
    return page &&
      canPopOutBrowserPage(page) &&
      !getBrowserPageRuntimeEnvironmentId(page, runtimeEnvironmentId)
      ? page.id
      : null
  })
  const open = pageId && !sshRouted ? getOpenInSeparateWindowAction(pageId) : null
  if (!open) {
    return null
  }
  return (
    <ContextMenuItem onSelect={open}>
      <AppWindow className="size-3.5" />
      {t('browser.popout.openInWindow', 'Open in separate window')}
    </ContextMenuItem>
  )
}
