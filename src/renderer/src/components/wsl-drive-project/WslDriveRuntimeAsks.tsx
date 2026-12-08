import React, { useEffect, useMemo, useState } from 'react'
import { MonitorCog } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import {
  wslDriveRuntimeAskProjects,
  wslDriveRuntimeAsksGlobalDefault,
  type AskRepo,
  type DriveShares
} from '../../../../shared/wsl-move/wsl-drive-runtime-ask'
import { planGlobalSwitchToWindows } from '../../../../shared/wsl-move/wsl-drive-runtime-global-switch'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useWslSidebarAskTurn } from '../wsl-move/wsl-sidebar-ask-order'
import { WslDriveRuntimeProjectAsk } from './WslDriveRuntimeProjectAsk'
import {
  askSaveFailedToast,
  notNowWslDriveRuntimeAsk,
  storeAskWriteDeps,
  WSL_DRIVE_ASK_CARD_CLASS
} from './wsl-drive-runtime-ask-actions'
import { switchGlobalDefaultToWindows } from './wsl-drive-runtime-ask-writes'

/** The clock and the drive answers for `letters`, read at mount and again on every window focus. */
function useAskClockAndDrives(letters: string): { now: number; driveShares: DriveShares | null } {
  const [now, setNow] = useState(() => Date.now())
  const [driveShares, setDriveShares] = useState<DriveShares | null>(null)
  useEffect(() => {
    let live = true
    const refresh = (): void => {
      setNow(Date.now())
      void window.api.wslDriveProject
        .mappedDrives(letters ? letters.split(',') : [])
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
  }, [letters])
  return { now, driveShares }
}

/** Drive letters (not C:) of local repos, as one stable string so the effect re-runs only when they change. */
function localDriveLetters(repos: readonly AskRepo[]): string {
  const letters = new Set<string>()
  for (const repo of repos) {
    const letter = /^([A-Za-z]):[\\/]/.exec(repo.path)?.[1]?.toUpperCase()
    if (letter && letter !== 'C' && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID) {
      letters.add(letter)
    }
  }
  return [...letters].sort().join(',')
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
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const letters = useMemo(() => localDriveLetters(repos), [repos])
  const { now, driveShares } = useAskClockAndDrives(letters)
  const askGlobal = useMemo(() => {
    if (!wslDriveRuntimeAsksGlobalDefault({ isWindows: true, settings, now })) {
      return false
    }
    // A project no single runtime keeps as it is gets its own ask first.
    const plan = planGlobalSwitchToWindows({
      projects,
      repos,
      settings,
      worktreePathsByRepo: Object.fromEntries(
        Object.entries(worktreesByRepo).map(([id, list]) => [id, list.map((w) => w.path)])
      )
    })
    return plan !== null && plan.conflicts.length === 0
  }, [projects, repos, settings, worktreesByRepo, now])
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
