import { sidebarPreviewActive } from '../../../../../shared/settings/sidebar-sections-intro'
import { Suspense, useState } from 'react'
import { toast } from 'sonner'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  sidebarSectionsIntroBlocked,
  SIDEBAR_SECTIONS_INTRO_BLOCKERS,
  sidebarSectionsIntroDue
} from './sidebar-sections-intro-due'
import { openSidebarSectionsSettings, useSidebarSectionControls } from '../sidebar-section-controls'
import { isSidebarSectionOffered } from '../sidebar-section-visibility'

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

async function persistIntro(patch: IntroPatch, done?: () => void): Promise<void> {
  try {
    await appStoreActions.updateSettingsOrThrow(patch)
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
  const preview = sidebarPreviewActive(settings?.sidebarSectionsIntro)
  const [saving, setSaving] = useState(false)
  const blocked = useAppStoreFields(
    SIDEBAR_SECTIONS_INTRO_BLOCKERS,
    (s) => s.activeView !== 'terminal' || sidebarSectionsIntroBlocked(s)
  )
  function save(patch: IntroPatch, done?: () => void): void {
    if (!saving) {
      setSaving(true)
      void persistIntro(patch, done).finally(() => setSaving(false))
    }
  }
  const controls = useSidebarSectionControls(settings, (patch) => {
    save({ ...patch, sidebarSectionsIntro: 'preview' })
  })
  const unifiedView =
    settings?.experimentalUnifiedSidebar === true ? (settings.unifiedSidebarView ?? {}) : null
  if (blocked || !sidebarSectionsIntroDue(settings)) {
    return null
  }

  const threadsOffered = isSidebarSectionOffered(settings, 'threads')
  const { projects, bots, threads } = controls
  const rows = [
    { id: 'projects', ...projects },
    // A description means Bots are turned off, so there is nothing to choose.
    ...(bots.description ? [] : [{ id: 'bots', ...bots }]),
    ...(threadsOffered ? [{ id: 'threads', ...threads }] : [])
  ]
  if (!preview && rows.length < 2) {
    return null
  }

  return (
    <Suspense fallback={null}>
      <SidebarSectionsIntroCard
        stage={preview ? 'preview' : 'intro'}
        rows={rows}
        threadsOffered={threadsOffered}
        saving={saving}
        onDismiss={() => save({ sidebarSectionsIntro: 'dismissed' }, showLaterToast)}
        onPreview={() => {
          save({ sidebarSectionsIntro: 'preview' }, () => {
            appStoreActions.setSidebarBody('workspaces')
            appStoreActions.setSidebarOpen(true)
          })
        }}
        onGoBack={() =>
          save(
            {
              sidebarSectionsIntro: bots.description ? 'restore-without-bots' : 'restore',
              // The undo record holds today's choices only.
              ...(unifiedView && {
                unifiedSidebarView: { ...unifiedView, showProjectsSection: undefined }
              })
            },
            showLaterToast
          )
        }
        onKeep={() =>
          save({ sidebarSectionsIntro: 'dismissed' }, () => {
            toast.success(t('settings.sidebarSections.intro.keptTitle', 'Sidebar sections saved'), {
              id: TOAST_ID,
              description: t(
                'settings.sidebarSections.intro.keptDescription',
                'You can change them anytime in Settings › Appearance.'
              ),
              action: settingsAction()
            })
          })
        }
      />
    </Suspense>
  )
}
