import { useCallback, useEffect, useState } from 'react'
import { Cloud, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { isCloudAccountRepo } from '../../../../shared/cloud-accounts/cloud-account-repo-scope'
import type { CloudProjectView } from '../../../../shared/cloud-accounts/cloud-account-types'
import {
  CLOUD_ACCOUNTS_CHANGED_EVENT,
  announceCloudAccountsChanged,
  pinCloudProject,
  readCloudProject
} from '../settings/cloud-accounts/cloud-accounts-rpc'
import { cloudProjectSourceLabel } from '../settings/cloud-accounts/cloud-account-copy'
import {
  openCloudAccountsSettings,
  openProjectCloudAccountsSettings
} from '../settings/cloud-accounts/open-cloud-accounts-settings'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'

const UNPIN = '__rules__'

async function pinProfile(
  repoId: string,
  profile: string | null
): Promise<CloudProjectView | null> {
  try {
    const view = await pinCloudProject(repoId, profile)
    announceCloudAccountsChanged()
    return view
  } catch (error) {
    toast.error(error instanceof Error ? error.message : String(error))
    return null
  }
}

/** The active project's cloud profile, and a menu to switch it without leaving the terminal. */
export function CloudAccountStatusSegment({
  initialView = null,
  defaultOpen = false
}: {
  initialView?: CloudProjectView | null
  defaultOpen?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const repoId = useAppStoreFields(
    ['repos', 'activeRepoId', 'activeWorkspaceExecutionHostId'],
    (state) => {
      const repo = selectRepoByIdForActiveWorkspace(state, state.activeRepoId)
      return repo && isCloudAccountRepo(repo) ? repo.id : null
    }
  )
  const [view, setView] = useState<CloudProjectView | null>(initialView)

  const load = useCallback(async () => {
    if (!repoId) {
      setView(null)
      return
    }
    try {
      setView(await readCloudProject(repoId))
    } catch {
      setView(null)
    }
  }, [repoId])

  useEffect(() => {
    if (initialView) {
      return
    }
    void load()
    const reload = (): void => void load()
    window.addEventListener(CLOUD_ACCOUNTS_CHANGED_EVENT, reload)
    return () => window.removeEventListener(CLOUD_ACCOUNTS_CHANGED_EVENT, reload)
  }, [initialView, load])

  if (!view || view.profiles.length === 0) {
    return null
  }
  const mismatch = view.providers.some((entry) => entry.mismatch)
  const name = view.profile?.name ?? t('settings.cloudAccounts.status.noProfile', 'No profile')
  const accounts = view.providers
    .filter((entry) => entry.account)
    .map((entry) => `${entry.label} · ${entry.account?.scopeName}`)
  const tooltip = mismatch
    ? t(
        'settings.cloudAccounts.status.tooltipMismatch',
        'Cloud profile {{name}}: a config file in this project points at another account',
        { name }
      )
    : t('settings.cloudAccounts.status.tooltip', 'Cloud profile: {{name}}', { name })

  return (
    <DropdownMenu modal={false} defaultOpen={defaultOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              className="inline-flex cursor-pointer items-center gap-1 rounded px-1 py-0.5 text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground"
              aria-label={tooltip}
            >
              {mismatch ? (
                <TriangleAlert className="size-3 text-status-warning" />
              ) : (
                <Cloud className="size-3" />
              )}
              <span>{name}</span>
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {tooltip}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        side="top"
        align="end"
        sideOffset={8}
        className="w-72"
      >
        <DropdownMenuLabel variant="title">
          {t('settings.cloudAccounts.status.menuTitle', 'Profile for this project')}
        </DropdownMenuLabel>
        <DropdownMenuLabel>{cloudProjectSourceLabel(view.source, t)}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={view.pinned ? (view.profile?.id ?? UNPIN) : UNPIN}
          onValueChange={(next) => {
            void pinProfile(view.repoId, next === UNPIN ? null : next).then((updated) => {
              if (updated) {
                setView(updated)
              }
            })
          }}
        >
          <DropdownMenuRadioItem value={UNPIN}>
            <span className="flex flex-col">
              <span>{t('settings.cloudAccounts.status.byRules', 'Let the rules decide')}</span>
              <span className="text-2xs font-normal text-muted-foreground">
                {view.pinned
                  ? t('settings.cloudAccounts.status.byRulesHint', 'Unpins {{name}}', { name })
                  : t('settings.cloudAccounts.status.byRulesNow', 'Now: {{name}}', { name })}
              </span>
            </span>
          </DropdownMenuRadioItem>
          {view.profiles.map((profile) => (
            <DropdownMenuRadioItem key={profile.id} value={profile.id}>
              <span className="flex flex-col">
                <span>{profile.name}</span>
                <span className="text-2xs font-normal text-muted-foreground">
                  {profile.accounts.length > 0
                    ? profile.accounts.map((account) => account.scopeName).join(' · ')
                    : t('settings.cloudAccounts.status.noAccounts', 'No accounts')}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {accounts.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            {accounts.map((line) => (
              <DropdownMenuLabel key={line}>{line}</DropdownMenuLabel>
            ))}
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => openProjectCloudAccountsSettings(view.repoId)}>
          {t('settings.cloudAccounts.status.openProject', 'Project accounts…')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={openCloudAccountsSettings}>
          {t('settings.cloudAccounts.status.manage', 'Manage accounts…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
