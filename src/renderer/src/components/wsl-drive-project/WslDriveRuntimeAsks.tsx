import React, { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { MonitorCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  wslDriveRuntimeAskProjects,
  wslDriveRuntimeAsksGlobalDefault
} from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import { WslDriveRuntimeProjectAsk } from './WslDriveRuntimeProjectAsk'
import {
  notNowWslDriveRuntimeAsk,
  switchGlobalDefaultToWindows,
  WSL_DRIVE_ASK_CARD_CLASS
} from './wsl-drive-runtime-ask-actions'

function GlobalDefaultAsk(): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const switchToWindows = (): void => {
    setBusy(true)
    void switchGlobalDefaultToWindows().then((saved) => {
      setBusy(false)
      if (!saved) {
        toast.error(t('wslDriveRuntimeAsk.saveFailed', "Couldn't save your choice. Try again."))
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
              'New projects run in WSL by default. Orca is ending support for running agents in WSL for projects on Windows drives, so new projects should run on Windows. Projects that use WSL now keep it until you choose for each one.'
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
              onClick={() =>
                void notNowWslDriveRuntimeAsk('global-default').catch(() =>
                  toast.error(
                    t('wslDriveRuntimeAsk.saveFailed', "Couldn't save your choice. Try again.")
                  )
                )
              }
            >
              {t('wslDriveRuntimeAsk.notNow', 'Not now')}
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}

/** Sidebar asks: the global WSL default, then one Windows-drive WSL project at a time. */
export default function WslDriveRuntimeAsks(): React.JSX.Element | null {
  const projects = useAppStore((s) => s.projects)
  const repos = useAppStore((s) => s.repos)
  const settings = useAppStore((s) => s.settings)
  // A lapsed "Not now" shows on the next mount; nothing polls the clock.
  const [now] = useState(() => Date.now())
  const askGlobal = useMemo(
    () => wslDriveRuntimeAsksGlobalDefault({ isWindows: true, settings, now }),
    [settings, now]
  )
  const project = useMemo(
    () => wslDriveRuntimeAskProjects({ isWindows: true, projects, repos, settings, now })[0],
    [projects, repos, settings, now]
  )
  if (!askGlobal && !project) {
    return null
  }
  return (
    <>
      {askGlobal ? <GlobalDefaultAsk /> : null}
      {project ? <WslDriveRuntimeProjectAsk key={project.projectId} ask={project} /> : null}
    </>
  )
}
