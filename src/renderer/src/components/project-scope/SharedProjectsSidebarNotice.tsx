import React from 'react'
import { FolderLock } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME } from '../sidebar/chrome/sidebar-nav-controls'

/** Stands in for the onboarding checklist on a web client limited to the projects shared with it. */
export function SharedProjectsSidebarNotice(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      data-shared-projects-notice=""
      className="flex items-start gap-2 rounded-md px-2 py-1.5 text-[13px] text-worktree-sidebar-foreground/60"
    >
      <FolderLock
        className={`mt-0.5 size-4 shrink-0 ${SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME}`}
        strokeWidth={1.75}
      />
      <span className="min-w-0 flex-1">
        <span className="block font-medium tracking-tight">
          {t('sidebar.sharedProjectsOnly.title', 'Shared projects only')}
        </span>
        <span className="block text-xs">
          {t(
            'sidebar.sharedProjectsOnly.detail',
            'You can browse and edit files. Terminals, agents and bots aren’t available on this connection.'
          )}
        </span>
      </span>
    </div>
  )
}
