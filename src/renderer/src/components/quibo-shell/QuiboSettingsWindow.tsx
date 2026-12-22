import type React from 'react'
import { useEffect, useMemo, useState } from 'react'
import { GitBranch, Info, Plug, Server, Users, Wallet, X, type LucideIcon } from 'lucide-react'
import { DismissableLayer } from 'radix-ui/internal'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsSegmentedControl'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import { pipelineComputers } from './quibo-pipeline-computers'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'
import { QuiboOrgOverviewPage } from './QuiboOrgOverviewPage'
import {
  QuiboOrgBudgetsPage,
  QuiboOrgIntegrationsPage,
  QuiboOrgMembersPage,
  QuiboOrgRemoteHostsPage,
  QuiboOrgWorkflowsPage
} from './QuiboOrgPages'
import { useQuiboOrgFacts } from './use-quibo-org-facts'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'
import type { QuiboOrgPageId, QuiboSettingsWindowState } from './use-quibo-settings-window'
import type { QuiboShellState } from './use-quibo-shell-state'

type WindowProps = {
  window: QuiboSettingsWindowState
  state: QuiboShellState
  notion: ReturnType<typeof useQuiboOrgNotion>
  settingsSlot: React.ReactNode
  onOpenCosts: () => void
}

type OrgPage = { id: QuiboOrgPageId; icon: LucideIcon; label: string; content: React.ReactNode }

function OrganisationPages({
  org,
  page,
  window: { openOrgPage, openSettings, requestClose },
  state,
  notion,
  onOpenCosts
}: Omit<WindowProps, 'settingsSlot'> & {
  org: QuiboOrgSummary
  page: QuiboOrgPageId
}): React.JSX.Element {
  const t = useTranslate()
  const { activeComputer, snapshot, fleet } = state
  const computers = useMemo(
    () => pipelineComputers({ activeComputer, activeOrg: org, snapshot, fleet }),
    [activeComputer, org, snapshot, fleet]
  )
  const entry = computers.find((computer) => computer.state === 'ready') ?? computers[0]
  const facts = useQuiboOrgFacts(entry, org.name, true)
  const directory = facts.directory?.status === 'ready' ? facts.directory : null
  const pages: OrgPage[] = [
    {
      id: 'overview',
      icon: Info,
      label: t('quibo.shell.orgPages.overview', 'Overview'),
      content: <QuiboOrgOverviewPage org={org} entry={entry} facts={facts} />
    },
    {
      id: 'integrations',
      icon: Plug,
      label: t('quibo.shell.orgMenu.integrations', 'Integrations'),
      content: <QuiboOrgIntegrationsPage org={org} target={state.target} notion={notion} />
    },
    {
      id: 'remote-hosts',
      icon: Server,
      label: t('quibo.shell.orgMenu.remoteHosts', 'Remote hosts'),
      content: (
        <QuiboOrgRemoteHostsPage
          org={org}
          state={state}
          computers={computers}
          onOpenRemoteHosts={() => openSettings('servers')}
        />
      )
    },
    {
      id: 'budgets',
      icon: Wallet,
      label: t('quibo.shell.orgMenu.budgets', 'Budgets'),
      content: (
        <QuiboOrgBudgetsPage
          org={org}
          computers={computers}
          onOpenCosts={() => requestClose(onOpenCosts)}
        />
      )
    }
  ]
  if (directory?.workflows) {
    pages.push({
      id: 'workflows',
      icon: GitBranch,
      label: t('quibo.shell.orgPages.workflows', 'Workflows'),
      content: <QuiboOrgWorkflowsPage workflows={directory.workflows} />
    })
  }
  if (directory?.members) {
    pages.push({
      id: 'members',
      icon: Users,
      label: t('quibo.shell.orgPages.members', 'Members & roles'),
      content: <QuiboOrgMembersPage members={directory.members} />
    })
  }
  const shown = pages.find(({ id }) => id === page) ?? pages[0]
  return (
    <div className="flex min-h-0 flex-1 flex-col @3xl:flex-row">
      <nav
        aria-label={org.name}
        className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-worktree-sidebar-border bg-worktree-sidebar p-2 scrollbar-sleek @3xl:w-64 @3xl:flex-col @3xl:overflow-y-auto @3xl:border-r @3xl:border-b-0 @3xl:p-3"
      >
        <p className="hidden truncate px-3 pb-1 text-xs font-medium text-worktree-sidebar-foreground/65 @3xl:block">
          {t('quibo.shell.orgPages.group', 'Organisation')}
        </p>
        {pages.map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            type="button"
            data-testid={`quibo-org-page-${id}`}
            aria-current={id === shown.id ? 'page' : undefined}
            onClick={() => openOrgPage(id)}
            className={cn(
              'flex min-h-8 shrink-0 items-center gap-2 rounded-md px-3 py-1 text-left text-[13px] leading-5 whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring @3xl:w-full',
              id === shown.id
                ? 'bg-worktree-sidebar-accent font-medium text-worktree-sidebar-accent-foreground'
                : 'text-worktree-sidebar-foreground/80 hover:bg-worktree-sidebar-accent/70 hover:text-worktree-sidebar-foreground'
            )}
          >
            <Icon
              className={cn(
                'size-4 shrink-0',
                id !== shown.id && 'text-worktree-sidebar-foreground/65'
              )}
            />
            {label}
          </button>
        ))}
      </nav>
      <section
        key={shown.id}
        data-testid="quibo-org-page"
        aria-label={shown.label}
        className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background px-4 py-6 scrollbar-sleek @3xl:px-8"
      >
        <div className="mx-auto flex max-w-[720px] flex-col gap-6">
          <h2 className="text-lg font-semibold">{shown.label}</h2>
          {shown.content}
        </div>
      </section>
    </div>
  )
}

/**
 * The topmost layer when nothing is open inside the window. Without a dismiss handler Radix leaves
 * Escape untouched, so a field or shortcut recorder that uses it gets it before the window does.
 */
function EscapeReachesContent({
  onUnfocusedEscape
}: {
  /** Nothing in the window has the focus, so its own key handler cannot see the key. */
  onUnfocusedEscape: (event: KeyboardEvent) => void
}): React.JSX.Element | null {
  const [mounted, setMounted] = useState(false)
  // Radix orders layers by mount, so this one has to come after the dialog's own.
  useEffect(() => setMounted(true), [])
  return mounted ? (
    <DismissableLayer.Root
      hidden
      onEscapeKeyDown={(event) => {
        if (document.activeElement === document.body) {
          onUnfocusedEscape(event)
        }
      }}
    />
  ) : null
}

// These float above every window; using one is not a click outside.
const FLOATING = '[data-sonner-toaster], [data-dictation-pill]'

/** Orca's Settings and the organisation's own pages, over the screen that stays mounted behind. */
export function QuiboSettingsWindow(props: WindowProps): React.JSX.Element {
  const t = useTranslate()
  const { window: settings, state, settingsSlot } = props
  const { open, orgPage, appVisited, openOrgPage, showAppSettings, requestClose, onClosed } =
    settings
  const org = state.activeOrg
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) {
      return
    }
    event.preventDefault()
    if (orgPage === null && useAppStore.getState().settingsSearchInputQuery) {
      appStoreActions.setSettingsSearchQuery('')
      return
    }
    requestClose()
  }
  return (
    <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
      <DialogContent
        surface="opaque-panel"
        showCloseButton={false}
        aria-describedby={undefined}
        data-testid="quibo-settings-window"
        className="@container dark flex h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden sm:h-[calc(100dvh-4rem)] sm:max-h-[900px] sm:w-[calc(100vw-4rem)] sm:max-w-[1180px]"
        style={QUIBO_SHELL_THEME_VARS as React.CSSProperties}
        onKeyDown={(event) => onEscape(event.nativeEvent)}
        onInteractOutside={(event) => {
          if (event.target instanceof Element && event.target.closest(FLOATING)) {
            event.preventDefault()
          }
        }}
        onCloseAutoFocus={onClosed}
      >
        <EscapeReachesContent onUnfocusedEscape={onEscape} />
        <DialogTitle className="sr-only">
          {t('quibo.shell.orgPages.windowTitle', 'Settings')}
        </DialogTitle>
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-3">
          {org ? (
            <SettingsSegmentedControl
              ariaLabel={t('quibo.shell.orgPages.switch', 'Which settings')}
              size="sm"
              value={orgPage === null ? 'app' : 'organisation'}
              onChange={(next) => (next === 'app' ? showAppSettings() : openOrgPage('overview'))}
              options={[
                {
                  value: 'organisation',
                  label: (
                    <span className="block max-w-40 truncate @3xl:max-w-80" title={org.name}>
                      {org.name}
                    </span>
                  )
                },
                {
                  value: 'app',
                  label: (
                    <span className="whitespace-nowrap">
                      {t('quibo.shell.orgPages.appSettings', 'App settings')}
                    </span>
                  )
                }
              ]}
            />
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            data-testid="quibo-settings-close"
            aria-label={t('quibo.shell.orgPages.close', 'Close settings')}
            onClick={() => requestClose()}
          >
            <X />
          </Button>
        </div>
        {org && orgPage !== null ? (
          <OrganisationPages key={org.name} {...props} org={org} page={orgPage} />
        ) : null}
        {appVisited ? (
          // Stays mounted behind the organisation pages, so unsaved edits and their guard survive.
          <div
            inert={orgPage !== null}
            className={cn(
              // The window has its own close button in the same corner.
              'min-h-0 flex-1 flex-col [&_[data-settings-card]>header>button:last-child]:hidden',
              orgPage === null ? 'flex' : 'hidden'
            )}
          >
            {settingsSlot}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
