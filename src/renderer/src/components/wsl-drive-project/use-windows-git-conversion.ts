import { useState } from 'react'
import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWslDriveLegacyGitRepo } from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { ProjectUpdateArgs } from '#shared/project/project-types'
import { repairWslDriveWorktrees } from './repair-wsl-drive-worktrees'
import { checkWslDriveProject, type WslDriveProjectCheck } from './wsl-drive-project-check'

type Step =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'review' | 'checking-again' | 'converting'; found: WslDriveProjectCheck }

/** Checks whether Git for Windows can take a WSL project over, and switches it once confirmed. */
export function useWindowsGitConversion({
  projectId,
  repoIds,
  t,
  updateProject
}: {
  projectId: string
  repoIds: readonly string[]
  t: Translate
  updateProject: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
}): {
  legacy: boolean
  leaveLegacy: () => void
  step: Step
  check: (options?: { startDistro: boolean }) => Promise<void>
  convert: (found: WslDriveProjectCheck) => Promise<void>
  repairWorktrees: (repoId: string) => Promise<void>
  cancel: () => void
  alignLineEndings: boolean
  setAlignLineEndings: (align: boolean) => void
} {
  const [step, setStep] = useState<Step>({ kind: 'idle' })
  const [alignLineEndings, setAlignLineEndings] = useState(true)
  // Pre-rollout project: Git on Windows except worktree commands, until a route is picked here.
  const legacy = useAppStoreKey('settings', (settings) =>
    repoIds.some((id) => isWslDriveLegacyGitRepo(settings, id))
  )
  const updateSettings = appStoreActions.updateSettings
  // The pick is the project's, so every repo of it leaves the set.
  const leaveLegacy = (): void => {
    const ids = useAppStore.getState().settings?.wslDriveLegacyGitRepoIds ?? []
    void updateSettings({ wslDriveLegacyGitRepoIds: ids.filter((id) => !repoIds.includes(id)) })
  }
  const look = (startDistro: boolean): Promise<WslDriveProjectCheck> =>
    checkWslDriveProject(projectId, startDistro, { target: 'windows-git', runsWindowsGit: false })
  const check = async ({ startDistro } = { startDistro: false }): Promise<void> => {
    const shown = 'found' in step ? step.found : null
    setStep(shown ? { kind: 'checking-again', found: shown } : { kind: 'checking' })
    try {
      setStep({ kind: 'review', found: await look(startDistro) })
    } catch {
      setStep(shown ? { kind: 'review', found: shown } : { kind: 'idle' })
      toast.error(t('wslDriveProject.checkFailed', 'Orca could not check this project.'))
    }
  }
  const convert = async (found: WslDriveProjectCheck): Promise<void> => {
    setStep({ kind: 'converting', found })
    try {
      const result = await window.api.wslDriveProject.convert({ projectId, alignLineEndings })
      if (!result.ok) {
        // Checked again, as workspaces in the distro have a card of their own.
        setStep({ kind: 'review', found: await look(false) })
        return
      }
      await updateProject(projectId, { localWindowsRuntimePreference: result.preference })
      if (legacy) {
        leaveLegacy()
      }
      setStep({ kind: 'idle' })
    } catch {
      setStep({ kind: 'review', found })
      toast.error(t('wslDriveProject.convertFailed', 'Orca could not switch Git.'))
    }
  }
  // Git for Windows rewrites the WSL-made links, then the project is checked again.
  const repairWorktrees = async (repoId: string): Promise<void> => {
    if (await repairWslDriveWorktrees({ projectId, repoId }, t)) {
      await check()
    }
  }
  return {
    legacy,
    leaveLegacy,
    step,
    check,
    convert,
    repairWorktrees,
    cancel: () => setStep({ kind: 'idle' }),
    alignLineEndings,
    setAlignLineEndings
  }
}
