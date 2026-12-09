import { ChevronRight, ExternalLink } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getWorkspaceEditorSshHost } from '@/components/file-actions/workspace-editor-ssh-target'
import {
  getOpenInEntryAvailability,
  openWorktreePath
} from '@/components/sidebar/workspace-actions/open/WorktreeOpenInMenu'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import { getRouteForLocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import { OpenInApplicationIcon } from '@/lib/files/os-open/open-in-app-catalog'
import { NO_OPEN_IN_APPLICATIONS } from '@/lib/files/os-open/open-in-application-selection'
import { getOpenFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import type { LinkActionRequest } from './link-action-request'

export function LinkOpenInActions({
  target,
  onSelect
}: {
  target: NonNullable<LinkActionRequest['openIn']>
  onSelect: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { workspaceId, path, position } = target
  const workspace = { workspaceId }
  const owner = useAppStore((state) =>
    getOpenFileRevealOwner(state, {
      worktreeId: workspaceId,
      runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(state, workspaceId)
    })
  )
  const sshHost = useAppStore(useShallow((state) => getWorkspaceEditorSshHost(state, workspace)))
  const applications = useAppStore(
    (state) => state.settings?.openInApplications ?? NO_OPEN_IN_APPLICATIONS
  )
  const route = getRouteForLocalPathOpenOwner(owner)
  const entries = applications
    .map((application) => ({
      application,
      availability: getOpenInEntryAvailability(
        { ...application, target: 'external-editor' },
        route.connectionId,
        route.runtimeEnvironmentId,
        route.ownerUnresolved,
        sshHost,
        t
      )
    }))
    .filter(({ availability }) => !availability.disabled)

  if (isWebClientLocation() || entries.length === 0) {
    return null
  }

  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="menu" className="group w-full justify-start">
          <ChevronRight className="size-3.5 group-data-[state=open]:rotate-90" />
          {t('auto.components.sidebar.WorktreeOpenInMenu.8009ab69a6', 'Open in')}
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="max-h-48 overflow-y-auto pl-4 scrollbar-sleek">
          {entries.map(({ application, availability }) => (
            <Button
              key={application.id}
              variant="ghost"
              size="menu"
              className="w-full justify-start"
              onClick={() => {
                onSelect()
                void openWorktreePath({
                  target: 'external-editor',
                  worktreePath: path,
                  ...route,
                  workspace,
                  openInApplicationId: application.id,
                  command: application.command,
                  subject: 'path',
                  position
                })
              }}
            >
              {application.command ? (
                <OpenInApplicationIcon application={application} size={14} />
              ) : (
                <ExternalLink className="size-3.5" />
              )}
              <span className="min-w-0 flex-1 truncate text-left" title={application.label}>
                {application.label}
              </span>
              {availability.metadata ? (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {availability.metadata}
                </span>
              ) : null}
            </Button>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
