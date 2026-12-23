import type React from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, X } from 'lucide-react'
import { DismissableLayer } from 'radix-ui/internal'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { QuiboOrgSummary } from '../../../../shared/quibo/control-room-types'
import type { QuiboOrgApps } from './quibo-org-apps'
import { pipelineComputers } from './quibo-pipeline-computers'
import { QUIBO_SHELL_THEME_VARS } from './quibo-shell-types'
import { QuiboOrgDirectoryPage } from './QuiboOrgDirectoryPage'
import { QuiboOrgOverviewPage } from './QuiboOrgOverviewPage'
import {
  QuiboOrgBudgetsPage,
  QuiboOrgIntegrationsPage,
  QuiboOrgMembersPage,
  QuiboOrgRemoteHostsPage,
  QuiboOrgWorkflowsPage
} from './QuiboOrgPages'
import { QuiboOrgSecretsPage } from './QuiboOrgSecretsPage'
import { QuiboSettingsOrgNav, quiboOrgNavPages, searchOrgNavPages } from './QuiboSettingsOrgNav'
import {
  closeOrcaSettingsSheet,
  isOrcaSettingsSearch,
  opensOrcaSettingsPage,
  useQuiboOrcaSettingsSidebar
} from './use-quibo-orca-settings-sidebar'
import { useQuiboOrgFacts } from './use-quibo-org-facts'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'
import type { QuiboOrgPageId, QuiboSettingsWindowState } from './use-quibo-settings-window'
import type { QuiboShellState } from './use-quibo-shell-state'
import type { QuiboSignOut } from './use-quibo-sign-out'

type WindowProps = {
  window: QuiboSettingsWindowState
  state: QuiboShellState
  notion: ReturnType<typeof useQuiboOrgNotion>
  apps: QuiboOrgApps
  signOut: QuiboSignOut
  settingsSlot: React.ReactNode
  onOpenCosts: () => void
  onOpenAppSecrets: (appId: string) => void
}

type OrgPageProps = Omit<WindowProps, 'settingsSlot'> & {
  org: QuiboOrgSummary
  page: QuiboOrgPageId
}

function OrgPageContent({
  org,
  page,
  window: { openSettings, requestClose },
  state,
  notion,
  apps,
  signOut,
  onOpenCosts,
  onOpenAppSecrets
}: OrgPageProps): React.JSX.Element {
  const { activeComputer, snapshot, fleet } = state
  const computers = useMemo(
    () => pipelineComputers({ activeComputer, activeOrg: org, snapshot, fleet }),
    [activeComputer, org, snapshot, fleet]
  )
  const entry = computers.find((computer) => computer.state === 'ready') ?? computers[0]
  const facts = useQuiboOrgFacts(entry, org.name, true)
  switch (page) {
    case 'overview':
      return <QuiboOrgOverviewPage org={org} entry={entry} facts={facts} signOut={signOut} />
    case 'members':
      return (
        <QuiboOrgDirectoryPage entry={entry} directory={facts.directory} part="members">
          {(members) => <QuiboOrgMembersPage members={members} />}
        </QuiboOrgDirectoryPage>
      )
    case 'workflows':
      return (
        <QuiboOrgDirectoryPage entry={entry} directory={facts.directory} part="workflows">
          {(workflows) => <QuiboOrgWorkflowsPage workflows={workflows} />}
        </QuiboOrgDirectoryPage>
      )
    case 'secrets':
      return (
        <QuiboOrgSecretsPage
          orgName={org.name}
          computers={computers}
          apps={apps}
          onOpenApp={(appId) => requestClose(() => onOpenAppSecrets(appId))}
        />
      )
    case 'integrations':
      return (
        <QuiboOrgIntegrationsPage
          org={org}
          target={state.target}
          computerName={
            activeComputer.isAllMachines && fleet.length > 1 ? state.targetComputerName : undefined
          }
          notion={notion}
        />
      )
    case 'remote-hosts':
      return (
        <QuiboOrgRemoteHostsPage
          org={org}
          state={state}
          onOpenRemoteHosts={() => openSettings('servers')}
        />
      )
    case 'budgets':
      return (
        <QuiboOrgBudgetsPage
          org={org}
          computers={computers}
          onOpenCosts={() => requestClose(onOpenCosts)}
        />
      )
  }
}

/** Covers Orca's page beside the sidebar, which stays mounted with its unsaved edits. */
function OrgPage({ label, ...props }: OrgPageProps & { label: string }): React.JSX.Element {
  return (
    <section
      data-testid="quibo-org-page"
      aria-label={label}
      className="absolute inset-0 flex flex-col bg-background @min-[816px]:left-64"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 pr-14 pl-14 text-[13px] @min-[816px]:pl-4">
        <span className="min-w-0 truncate text-muted-foreground" title={props.org.name}>
          {props.org.name}
        </span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="shrink-0 font-medium">{label}</span>
      </div>
      <div
        key={props.page}
        className="min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-24 scrollbar-sleek @min-[816px]:px-8"
      >
        <div className="mx-auto flex max-w-[720px] flex-col gap-6">
          <h2 className="text-lg font-semibold">{label}</h2>
          <OrgPageContent key={props.org.name} {...props} />
        </div>
      </div>
    </section>
  )
}

/** One sidebar: the organisation's pages, then Orca's own. */
function SettingsPages({ settingsSlot, ...props }: WindowProps): React.JSX.Element {
  const t = useTranslate()
  const { orgPage, openOrgPage, showAppSettings } = props.window
  const org = props.state.activeOrg
  const slotRef = useRef<HTMLDivElement>(null)
  const query = useAppStoreKey('settingsSearchInputQuery')
  const searching = query.trim() !== ''
  const pages = useMemo(() => quiboOrgNavPages(t), [t])
  const listed = !org ? [] : searching ? searchOrgNavPages(pages, query) : pages
  const shown = org ? pages.find(({ id }) => id === orgPage) : undefined
  const navHost = useQuiboOrcaSettingsSidebar(slotRef, {
    orgPageShown: shown !== undefined,
    orgPageFound: searching && listed.length > 0
  })
  const openPage = (page: QuiboOrgPageId): void => {
    openOrgPage(page)
    closeOrcaSettingsSheet()
  }
  return (
    <>
      <div
        ref={slotRef}
        onClickCapture={({ target }) => {
          if (opensOrcaSettingsPage(target, searching)) {
            showAppSettings()
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.nativeEvent.isComposing ||
            !isOrcaSettingsSearch(event.target)
          ) {
            return
          }
          // Orca takes the key only when it opens a result of its own.
          if (event.defaultPrevented) {
            showAppSettings()
          } else if (searching && listed.length > 0) {
            event.preventDefault()
            openPage(listed[0].id)
          }
        }}
        className={cn(
          // The window's own close button covers Orca's.
          '@container relative isolate flex min-h-0 flex-1 flex-col [&_[data-settings-card]>header>button:last-child]:invisible',
          // Hidden, not inert: Orca's button for the sidebar in a narrow window stays usable.
          shown &&
            '[&_[data-settings-card]]:invisible [&_[data-settings-card]>header>button[aria-haspopup=dialog]]:visible [&_[data-settings-card]>header>button[aria-haspopup=dialog]]:z-10'
        )}
      >
        {settingsSlot}
        {org && shown ? <OrgPage {...props} org={org} page={shown.id} label={shown.label} /> : null}
      </div>
      {createPortal(
        <QuiboSettingsOrgNav
          pages={listed}
          current={shown?.id ?? null}
          searching={searching}
          onOpen={openPage}
        />,
        navHost
      )}
    </>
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

/** Orca's Settings with the organisation's own pages, over the screen that stays mounted behind. */
export function QuiboSettingsWindow(props: WindowProps): React.JSX.Element {
  const t = useTranslate()
  const { open, requestClose, onClosed } = props.window
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) {
      return
    }
    event.preventDefault()
    if (useAppStore.getState().settingsSearchInputQuery) {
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
        className="dark flex h-[calc(100dvh-1rem)] max-w-[calc(100vw-1rem)] flex-col overflow-hidden sm:h-[calc(100dvh-4rem)] sm:max-h-[900px] sm:w-[calc(100vw-4rem)] sm:max-w-[1180px]"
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
        <SettingsPages {...props} />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="absolute top-2 right-3 z-10"
          data-testid="quibo-settings-close"
          aria-label={t('quibo.shell.orgPages.close', 'Close settings')}
          onClick={() => requestClose()}
        >
          <X />
        </Button>
      </DialogContent>
    </Dialog>
  )
}
