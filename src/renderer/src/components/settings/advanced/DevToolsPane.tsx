import { toast } from 'sonner'
import { Bell, Info, OctagonX, Sparkles, Trash2 } from 'lucide-react'
import { Button } from '../../ui/button'
import { Badge } from '../../ui/badge'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { showDeleteWorktreeFailureToast } from '../../sidebar/workspace-actions/deletion/delete-worktree-failure-toast'
import { showLocalBaseRefUpdateSuggestionToast } from '../../sidebar/workspace-creation/base-ref-update/local-base-ref-suggestion-toast'
import { useTopoProfileAuthStatusRefresh } from '@/components/topo-profiles/use-topo-profile-auth-status-refresh'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
<<<<<<< HEAD
import { TopoSignInButton, TopoSignInWaitNotice } from '../../topo-profiles/TopoSignInProgress'
=======
import { OrcaSignInButton, OrcaSignInWaitNotice } from '../../orca-profiles/OrcaSignInProgress'
import { appStoreActions } from '@/store/actions'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

const LONG_WORKSPACE_NAME = 'feature/dev-toast-layout-with-a-long-workspace-name'
const DEV_TOAST_DESCRIPTION =
  'This is intentionally long copy for checking width, line wrapping, icon alignment, action placement, and close-button overlap in the shared toast frame.'

type DevToastAction = {
  title: string
  description: string
  icon: React.ReactNode
  onClick: () => void
}

function DevToastActionButton({ action }: { action: DevToastAction }): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={action.onClick}
      className="h-auto min-h-9 justify-start gap-2 whitespace-normal px-3 py-2 text-left"
    >
      <span className="mt-0.5 text-muted-foreground">{action.icon}</span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{action.title}</span>
        <span className="block text-xs leading-4 text-muted-foreground">{action.description}</span>
      </span>
    </Button>
  )
}

function showNativeActionToast(): void {
  toast.info(
    translate(
      'auto.components.settings.DevToolsPane.nativeActionLayoutCheck',
      'Native action layout check'
    ),
    {
      description: DEV_TOAST_DESCRIPTION,
      duration: 10000,
      cancel: {
        label: translate('auto.components.settings.DevToolsPane.secondary', 'Secondary'),
        onClick: () =>
          toast.message(
            translate(
              'auto.components.settings.DevToolsPane.secondaryActionClicked',
              'Secondary action clicked'
            )
          )
      },
      action: {
        label: translate('auto.components.settings.DevToolsPane.primaryAction', 'Primary action'),
        onClick: () =>
          toast.success(
            translate(
              'auto.components.settings.DevToolsPane.primaryActionClicked',
              'Primary action clicked'
            )
          )
      }
    }
  )
}

function showBehindBaseRefToast(): void {
  let enabled = false
  showLocalBaseRefUpdateSuggestionToast(
    {
      baseRef: 'origin/canary',
      localBranch: 'canary',
      behind: 2
    },
    {
      updateSettings: async (updates) => {
        enabled = updates.refreshLocalBaseRefOnWorktreeCreate === true
      },
      getSettings: () =>
        ({
          refreshLocalBaseRefOnWorktreeCreate: enabled
        }) as AppState['settings'],
      openSettingsPage: () => {},
      openSettingsTarget: () => {}
    }
  )
}

function showDeleteFailureToast(): void {
  showDeleteWorktreeFailureToast({
    error: translate(
      'auto.components.settings.DevToolsPane.branchHasChanges',
      'branch has changes'
    ),
    canForceDelete: true,
    forceDeleteReason: 'dirty',
    onDeleteAnyway: () =>
      toast.error(
        translate(
          'auto.components.settings.DevToolsPane.deleteAnywayClicked',
          'Delete Anyway clicked'
        )
      ),
    onViewChanges: () =>
      toast.message(
        translate(
          'auto.components.settings.DevToolsPane.viewChangesClicked',
          'View Changes clicked'
        )
      ),
    onForceDelete: () =>
      toast.error(
        translate(
          'auto.components.settings.DevToolsPane.forceDeleteClicked',
          'Force Delete clicked'
        ),
        {
          description: translate(
            'auto.components.settings.DevToolsPane.devOnlyCallback',
            'Dev-only callback.'
          )
        }
      ),
    worktreeId: 'dev-toast-worktree',
    worktreeName: LONG_WORKSPACE_NAME
  })
}

// Preview Cloud auth under dev environment flags while packaged account switchers remain hidden.
function TopoCloudDevSubsection(): React.JSX.Element {
  const t = useTranslate()
<<<<<<< HEAD
  const authStatus = useAppStore((s) => s.topoProfileAuthStatus)
  const signOut = useAppStore((s) => s.signOutCurrentTopoProfile)
  const refresh = useAppStore((s) => s.fetchTopoProfileAuthStatus)
=======
  const authStatus = useAppStore((s) => s.orcaProfileAuthStatus)
  const signOut = appStoreActions.signOutCurrentOrcaProfile
  const refresh = appStoreActions.fetchOrcaProfileAuthStatus
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  const configured = authStatus?.configured === true
  const connected = authStatus?.state === 'connected'
  useTopoProfileAuthStatusRefresh()

  return (
    <SettingsGroup
      title={t('auto.components.settings.DevToolsPane.topoCloud', 'Topo Cloud')}
      description={t(
        'auto.components.settings.DevToolsPane.topoCloudDescription',
        'Dev-only preview of first-party cloud sign-in. Hidden in production; in dev it also appears in the sidebar account switcher once TOPO_CLOUD_API_URL and TOPO_CLOUD_CLIENT_ID are set.'
      )}
      action={
        <Badge variant="outline">
          {t('auto.components.settings.DevToolsPane.devOnly', 'Dev only')}
        </Badge>
      }
      bodyClassName="py-4"
    >
      {configured ? (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            {t('auto.components.settings.DevToolsPane.topoCloudStatus', 'Status')}:{' '}
            <span className="font-medium text-foreground">{authStatus?.state}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {connected ? (
              <Button type="button" variant="outline" size="sm" onClick={() => void signOut()}>
                {t('auto.components.settings.DevToolsPane.topoCloudSignOut', 'Sign out')}
              </Button>
            ) : (
              <TopoSignInButton variant="outline" size="sm">
                {t('auto.components.settings.DevToolsPane.topoCloudConnect', 'Connect profile')}
              </TopoSignInButton>
            )}
            {connected ? null : <TopoSignInWaitNotice className="basis-full" />}
            <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()}>
              {t('auto.components.settings.DevToolsPane.topoCloudRefresh', 'Refresh status')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {authStatus?.setupMessage ??
            t(
              'auto.components.settings.DevToolsPane.topoCloudNotConfigured',
              'Set TOPO_CLOUD_API_URL and TOPO_CLOUD_CLIENT_ID to preview Topo Cloud sign-in in this dev build.'
            )}
        </p>
      )}
    </SettingsGroup>
  )
}

export function DevToolsPane(): React.JSX.Element {
  const t = useTranslate()
  const actions: DevToastAction[] = [
    {
      title: t('auto.components.settings.DevToolsPane.infoToast', 'Info toast'),
      description: t(
        'auto.components.settings.DevToolsPane.infoToastDescription',
        'Long informational copy with no explicit action.'
      ),
      icon: <Info className="size-4" />,
      onClick: () =>
        toast.info(
          t(
            'auto.components.settings.DevToolsPane.localCanaryBehind',
            'Local canary is behind origin/canary'
          ),
          {
            description: DEV_TOAST_DESCRIPTION,
            duration: 10000
          }
        )
    },
    {
      title: t('auto.components.settings.DevToolsPane.successToast', 'Success toast'),
      description: t(
        'auto.components.settings.DevToolsPane.successToastDescription',
        'Short confirmation state.'
      ),
      icon: <Sparkles className="size-4" />,
      onClick: () =>
        toast.success(t('auto.components.settings.DevToolsPane.settingsSaved', 'Settings saved'), {
          description: t(
            'auto.components.settings.DevToolsPane.shortSuccessCopy',
            'Short success copy.'
          )
        })
    },
    {
      title: t('auto.components.settings.DevToolsPane.errorToast', 'Error toast'),
      description: t(
        'auto.components.settings.DevToolsPane.errorToastDescription',
        'Long error copy without recovery actions.'
      ),
      icon: <OctagonX className="size-4" />,
      onClick: () =>
        toast.error(
          t(
            'auto.components.settings.DevToolsPane.failedToSyncWorkspaceMetadata',
            'Failed to sync workspace metadata'
          ),
          {
            description: DEV_TOAST_DESCRIPTION,
            duration: 10000
          }
        )
    },
    {
      title: t('auto.components.settings.DevToolsPane.nativeActionToast', 'Native action toast'),
      description: t(
        'auto.components.settings.DevToolsPane.nativeActionToastDescription',
        'Uses Sonner action and cancel slots.'
      ),
      icon: <Bell className="size-4" />,
      onClick: showNativeActionToast
    },
    {
      title: t('auto.components.settings.DevToolsPane.deleteFailureToast', 'Delete failure toast'),
      description: t(
        'auto.components.settings.DevToolsPane.deleteFailureToastDescription',
        'Custom footer with View and Force Delete.'
      ),
      icon: <Trash2 className="size-4" />,
      onClick: showDeleteFailureToast
    },
    {
      title: t('auto.components.settings.DevToolsPane.behindBaseRefToast', 'Behind base ref toast'),
      description: t(
        'auto.components.settings.DevToolsPane.behindBaseRefToastDescription',
        'Persistent prompt with an inline Settings link and footer action.'
      ),
      icon: <Bell className="size-4" />,
      onClick: showBehindBaseRefToast
    }
  ]

  return (
    <div className="space-y-8">
      <SettingsGroup
        title={t(
          'auto.components.settings.DevToolsPane.notificationPlayground',
          'Notification playground'
        )}
        description={t(
          'auto.components.settings.DevToolsPane.notificationPlaygroundDescription',
          'Dev-only triggers for checking toast layout, recovery actions, and long-copy wrapping.'
        )}
        action={
          <Badge variant="outline">
            {t('auto.components.settings.DevToolsPane.devOnly', 'Dev only')}
          </Badge>
        }
        bodyClassName="py-4"
      >
        <div className="grid gap-2 sm:grid-cols-2">
          {actions.map((action) => (
            <DevToastActionButton key={action.title} action={action} />
          ))}
        </div>
      </SettingsGroup>

      <TopoCloudDevSubsection />
    </div>
  )
}
