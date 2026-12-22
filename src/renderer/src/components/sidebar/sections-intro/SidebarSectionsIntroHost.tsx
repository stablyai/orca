import { Suspense, useEffect, useRef, useState } from 'react'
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

type IntroPatch = Parameters<typeof appStoreActions.updateSettings>[0]

const sectionKeys = ['showProjectsSection', 'showBotsSection', 'showThreadsSection'] as const

async function persistIntro(patch: IntroPatch, done?: () => void): Promise<void> {
  try {
    await appStoreActions.updateSettingsOrThrow({ ...patch, sidebarSectionsIntro: 'dismissed' })
  } catch {
    toast.error(
      translate(
        'settings.sidebarSections.intro.failed',
        'Could not save sidebar settings. Try again.'
      )
    )
    return
  }
  done?.()
}

/** One-time sidebar sections announcement and its live preview; mounted once in the main window. */
export function SidebarSectionsIntroHost(): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const [preview, setPreview] = useState(false)
  const [saving, setSaving] = useState(false)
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
  function save(patch: IntroPatch, done?: () => void): void {
    if (!saving) {
      setSaving(true)
      void persistIntro(patch, done).finally(() => setSaving(false))
    }
  }
  const undo = useRef<IntroPatch>({})
  useEffect(() => {
    // A second toggle or an independent edit back to the previous value ends our ownership.
    for (const key of sectionKeys) {
      if (undo.current[key] !== undefined && settings?.[key] === undo.current[key]) {
        delete undo.current[key]
      }
    }
  }, [settings])
  const controls = useSidebarSectionControls(settings, (patch) => {
    const key = sectionKeys.find((key) => patch[key] !== undefined)
    if (!key) {
      return
    }
    // Settings can publish before the write resolves.
    const original = undo.current[key] ?? settings?.[key] ?? !patch[key]
    save(patch, () => {
      if (original === patch[key]) {
        delete undo.current[key]
      } else {
        undo.current[key] = original
      }
    })
  })
  const offered =
    settings?.sidebarSectionsIntro === 'ready' &&
    settings.showProjectsSection === undefined &&
    settings.showBotsSection === undefined &&
    settings.showThreadsSection === undefined
  if (blocked || (!preview && !offered)) {
    return null
  }

  const { projects, bots, threads } = controls
  const rows = [
    { id: 'projects', ...projects, label: t('dashboard.sidebar.projects', 'Projects') },
    // A description means Bots are turned off, so there is nothing to choose.
    ...(bots.description ? [] : [{ id: 'bots', ...bots }]),
    { id: 'threads', ...threads }
  ]

  return (
    <Suspense fallback={null}>
      <SidebarSectionsIntroCard
        stage={preview ? 'preview' : 'intro'}
        rows={rows}
        saving={saving}
        onDismiss={() => save({}, showLaterToast)}
        onPreview={() => {
          save({}, () => {
            setPreview(true)
            appStoreActions.setSidebarBody('workspaces')
            appStoreActions.setSidebarOpen(true)
          })
        }}
        onGoBack={() => {
          save(undo.current, () => {
            setPreview(false)
            showLaterToast()
          })
        }}
        onKeep={() => {
          setPreview(false)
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
