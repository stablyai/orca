import { useState } from 'react'
import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import type { WslDriveProjectPreview } from '#shared/wsl-move/wsl-drive-project-types'
import { repairWslDriveWorktrees } from './repair-wsl-drive-worktrees'
import type { WslDriveHostFolder } from './WslDriveHostFolderChoice'
import { askSaveFailedToast, storeAskWriteDeps } from './wsl-drive-runtime-ask-actions'
import { saveWindowsRuntime } from './wsl-drive-runtime-ask-writes'

type Step =
  | { kind: 'ask' }
  | { kind: 'checking' }
  | { kind: 'review'; preview: WslDriveProjectPreview }
  | { kind: 'converting'; preview: WslDriveProjectPreview }
  | { kind: 'host-folder'; folder: WslDriveHostFolder }

/** Checks a WSL project on a Windows drive, then switches its runtime to Windows once confirmed. */
export function useRunProjectOnWindows(
  projectId: string,
  t: Translate,
  onReviewing: (open: boolean) => void
): {
  step: Step
  setStep: (next: Step) => void
  check: () => Promise<void>
  convert: (preview: WslDriveProjectPreview) => Promise<void>
  repairWorktrees: (repoId: string) => Promise<void>
  alignLineEndings: boolean
  setAlignLineEndings: (align: boolean) => void
} {
  const [step, setStepState] = useState<Step>({ kind: 'ask' })
  const setStep = (next: Step): void => {
    setStepState(next)
    onReviewing(next.kind !== 'ask')
  }
  // Off by default: once on Windows, only a WSL shell in this repo would read the setting.
  const [alignLineEndings, setAlignLineEndings] = useState(false)
  const check = async (): Promise<void> => {
    setStep({ kind: 'checking' })
    try {
      setStep({
        kind: 'review',
        preview: await window.api.wslDriveProject.preview(projectId, 'windows')
      })
    } catch {
      setStep({ kind: 'ask' })
      toast.error(t('wslDriveProject.checkFailed', 'Orca could not check this project.'))
    }
  }
  const convert = async (preview: WslDriveProjectPreview): Promise<void> => {
    setStep({ kind: 'converting', preview })
    try {
      const result = await window.api.wslDriveProject.convert({
        projectId,
        alignLineEndings: false,
        target: 'windows'
      })
      if (!result.ok) {
        setStep({ kind: 'review', preview: { ...preview, blockers: result.blockers } })
        return
      }
      if (!(await saveWindowsRuntime(storeAskWriteDeps(), projectId))) {
        setStep({ kind: 'review', preview })
        askSaveFailedToast()
        return
      }
      // Unpinned, the card goes: the project no longer runs in WSL.
      setStep({ kind: 'ask' })
      if (alignLineEndings) {
        // Only now, so a failed runtime save never leaves the repo's config changed.
        await window.api.wslDriveProject.alignLineEndings(projectId).catch(() => {
          toast.error(
            t(
              'wslDriveRuntimeAsk.project.lineEndingsFailed',
              'Orca could not set core.autocrlf in this repo.'
            )
          )
        })
      }
    } catch {
      setStep({ kind: 'review', preview })
      askSaveFailedToast()
    }
  }
  // Git for Windows rewrites the WSL-made links, then the project is checked again.
  const repairWorktrees = async (repoId: string): Promise<void> => {
    if (await repairWslDriveWorktrees({ projectId, repoId, target: 'windows' }, t)) {
      await check()
    }
  }
  return {
    step,
    setStep,
    check,
    convert,
    repairWorktrees,
    alignLineEndings,
    setAlignLineEndings
  }
}
