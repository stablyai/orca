import { Suspense, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { openSidebarSectionsSettings, useSidebarSectionControls } from '../sidebar-section-controls'

const SidebarSectionsIntroCard = lazy(() =>
  import('./SidebarSectionsIntroCard').then((module) => ({
    default: module.SidebarSectionsIntroCard
  }))
)

const settingsAction = () => ({
  label: translate('appRail.intro.openSettings', 'Open Settings'),
  onClick: openSidebarSectionsSettings
})

const TOAST_ID = 'sidebar-sections-intro'

function showLaterToast(): void {
  toast(translate('settings.sidebarSections.intro.laterTitle', 'Sidebar left as it was'), {
    id: TOAST_ID,
    description: translate(
      'settings.sidebarSections.intro.laterDescription',
      'You can show or hide sections anytime in Settings › Appearance.'
    ),
    action: settingsAction()
  })
}

/** One-time sidebar sections announcement and its live preview; mounted once in the main window. */
export function SidebarSectionsIntroHost(): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  // Set while previewing: whether Threads view was already on, to restore on Go back.
  const [preview, setPreview] = useState<{ threadsWasOn: boolean } | null>(null)
  // The dismissed write lands later; an answered intro must not show again meanwhile.
  const [answered, setAnswered] = useState(false)
  const blocked = useAppStoreFields(
    [
      'activeView',
      'activeContextualTourId',
      'activeModal',
      'appRailIntroStage',
      'worktreeCardsIntroChoice',
      'worktreeCardsMinimalDisplayIntroOpen'
    ],
    (s) =>
      s.activeView !== 'terminal' ||
      s.activeContextualTourId !== null ||
      s.activeModal !== 'none' ||
      s.appRailIntroStage !== null ||
      s.worktreeCardsIntroChoice !== null ||
      s.worktreeCardsMinimalDisplayIntroOpen
  )
  const controls = useSidebarSectionControls(settings, appStoreActions.updateSettings)
  const offered =
    settings?.sidebarSectionsIntro === 'ready' &&
    settings.showProjectsSection === undefined &&
    settings.showBotsSection === undefined &&
    settings.showThreadsSection === undefined
  if (answered || (!preview && (!offered || blocked))) {
    return null
  }

  const { projects, bots, threads } = controls
  const shown = [projects, bots, threads].filter((control) => control.checked).length
  const rows = [
    { id: 'projects', ...projects, label: t('dashboard.sidebar.projects', 'Projects') },
    // A description means Bots are turned off, so there is nothing to choose.
    ...(bots.description ? [] : [{ id: 'bots', ...bots }]),
    {
      id: 'threads',
      ...threads,
      experimental: true,
      onChange: (checked: boolean) =>
        appStoreActions.updateSettings({
          experimentalThreadsView: checked || preview?.threadsWasOn === true,
          showThreadsSection: checked
        })
    }
  ].map((row) => ({ ...row, disabled: row.checked && shown === 1 }))

  return (
    <Suspense fallback={null}>
      <SidebarSectionsIntroCard
        stage={preview ? 'preview' : 'intro'}
        rows={rows}
        onDismiss={() => {
          setAnswered(true)
          void appStoreActions.updateSettings({ sidebarSectionsIntro: 'dismissed' })
          showLaterToast()
        }}
        onPreview={() => {
          setPreview({ threadsWasOn: settings?.experimentalThreadsView === true })
          void appStoreActions.updateSettings({ sidebarSectionsIntro: 'dismissed' })
          appStoreActions.setSidebarBody('workspaces')
          appStoreActions.setSidebarOpen(true)
        }}
        onGoBack={() => {
          void appStoreActions.updateSettings({
            showProjectsSection: true,
            showBotsSection: true,
            showThreadsSection: true,
            experimentalThreadsView: preview?.threadsWasOn === true
          })
          setAnswered(true)
          showLaterToast()
        }}
        onKeep={() => {
          setAnswered(true)
          toast.success(t('settings.sidebarSections.intro.keptTitle', 'Sidebar sections saved'), {
            id: TOAST_ID,
            description: t(
              'settings.sidebarSections.intro.keptDescription',
              'You can change them anytime in Settings › Appearance.'
            ),
            action: settingsAction()
          })
        }}
      />
    </Suspense>
  )
}
