import React, { useEffect, useMemo, useState } from 'react'
import { MonitorCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  wslDriveRuntimeAskProjects,
  wslDriveRuntimeAsksGlobalDefault,
  type DriveShares
} from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import { useWslSidebarAskTurn } from '../wsl-move/wsl-sidebar-ask-order'
import { WslDriveRuntimeProjectAsk } from './WslDriveRuntimeProjectAsk'
import {
  askSaveFailedToast,
  notNowWslDriveRuntimeAsk,
  storeAskWriteDeps,
  WSL_DRIVE_ASK_CARD_CLASS
} from './wsl-drive-runtime-ask-actions'
import { switchGlobalDefaultToWindows } from './wsl-drive-runtime-ask-writes'

/** The clock and main's last-known mapped drives, read at mount and again on every window focus. */
function useAskClockAndDrives(): { now: number; driveShares: DriveShares | null } {
  const [now, setNow] = useState(() => Date.now())
  const [driveShares, setDriveShares] = useState<DriveShares | null>(null)
  useEffect(() => {
    let live = true
    const refresh = (): void => {
      setNow(Date.now())
      void window.api.wslDriveProject
        .mappedDrives()
        .then((answers) => {
          if (live) {
            setDriveShares(
              Object.fromEntries(answers.map((a) => [a.letter.toUpperCase(), a.share]))
            )
          }
        })
        .catch(() => undefined)
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      live = false
      window.removeEventListener('focus', refresh)
    }
  }, [])
  return { now, driveShares }
}

function GlobalDefaultAsk(): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const switchToWindows = (): void => {
    setBusy(true)
    void switchGlobalDefaultToWindows(storeAskWriteDeps()).then((saved) => {
      setBusy(false)
      if (!saved) {
        askSaveFailedToast()
      }
    })
  }
  return (
    <section
      aria-label={t('wslDriveRuntimeAsk.global.title', 'Make Windows the default runtime')}
      data-testid="wsl-drive-runtime-ask-global"
      className={WSL_DRIVE_ASK_CARD_CLASS}
    >
      <div className="flex items-start gap-2">
        <MonitorCog className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-xs font-semibold leading-snug">
            {t('wslDriveRuntimeAsk.global.title', 'Make Windows the default runtime')}
          </p>
          <p className="text-xs leading-snug text-muted-foreground">
            {t(
              'wslDriveRuntimeAsk.global.why',
              'New projects run in WSL by default. Orca is ending support for running agents in WSL for projects on Windows drives, so new projects should run on Windows, where agents may need you to sign in again. Projects that use WSL now keep it, and keep their agent sign-ins, until you choose for each one.'
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="xs" disabled={busy} onClick={switchToWindows}>
              {t('wslDriveRuntimeAsk.global.useWindows', 'Use Windows')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void notNowWslDriveRuntimeAsk().catch(() => askSaveFailedToast())}
            >
              {t('wslDriveRuntimeAsk.notNow', 'Not now')}
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}

/** One card at a time: the global WSL default first, then each Windows-drive WSL project. */
export default function WslDriveRuntimeAsks(): React.JSX.Element | null {
  const projects = useAppStore((s) => s.projects)
  const repos = useAppStore((s) => s.repos)
  const settings = useAppStore((s) => s.settings)
  const { now, driveShares } = useAskClockAndDrives()
  const askGlobal = useMemo(
    () => wslDriveRuntimeAsksGlobalDefault({ isWindows: true, settings, now }),
    [settings, now]
  )
  const project = useMemo(
    () =>
      driveShares
        ? wslDriveRuntimeAskProjects({
            isWindows: true,
            projects,
            repos,
            driveShares,
            settings,
            now
          })[0]
        : undefined,
    [projects, repos, driveShares, settings, now]
  )
  const myTurn = useWslSidebarAskTurn('wsl-drive-runtime', askGlobal || project !== undefined)
  if (!myTurn) {
    return null
  }
  if (askGlobal) {
    return <GlobalDefaultAsk />
  }
  return project ? <WslDriveRuntimeProjectAsk key={project.projectId} ask={project} /> : null
}
