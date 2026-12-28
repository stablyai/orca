import { useState } from 'react'
import { toast } from 'sonner'
import { useRestartCancelled } from '@/app-shell/shutdown/use-restart-cancelled'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type {
  WslDriveUncConversionRequest,
  WslDriveUncConversionResult
} from '../../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import {
  wslDriveUncConversionMessages,
  wslDriveUncConversionRetryable,
  type WslDriveUncConversionProblem
} from './wsl-drive-unc-conversion-copy'

export type WslDriveUncConversionStep =
  | { kind: 'idle' }
  | { kind: 'review' }
  /** `worktrees`: the WSL Git worktrees the user agreed to point at Windows paths. */
  | { kind: 'converting'; worktrees?: string[] }
  /** WSL Git worktrees the conversion points at Windows paths; the next convert accepts them. */
  | { kind: 'worktrees'; paths: string[] }
  /** `lasting`: neither a retry nor a restart converts it. */
  | { kind: 'problem'; messages: string[]; retry: boolean; lasting: boolean }

/**
 * Converts UNC Windows-drive projects to `drivePath` only when the user confirms; success
 * restarts Orca. `offline`: the projects are offline, which changes the remedies the copy offers.
 */
export function useWslDriveUncConversion(
  request: WslDriveUncConversionRequest | null,
  drivePath: string | null,
  offline = false
): {
  step: WslDriveUncConversionStep
  setStep: (step: WslDriveUncConversionStep) => void
  convert: () => Promise<void>
  /** The WSL Git worktrees this conversion points at Windows paths, once main named them. */
  linkedWorktrees: string[] | null
} {
  const t = useTranslate()
  const [step, setStep] = useState<WslDriveUncConversionStep>({ kind: 'idle' })
  const showProblem = (result: WslDriveUncConversionProblem): void => {
    if (!request || !drivePath) {
      return
    }
    const retry = wslDriveUncConversionRetryable(result)
    setStep({
      kind: 'problem',
      // Two repos refused alike read as one line.
      messages: [
        ...new Set(
          wslDriveUncConversionMessages(result, drivePath, {
            distro: request.distro,
            offline,
            repoPath: (id) =>
              useAppStore
                .getState()
                .repos.find(
                  (repo) =>
                    repo.id === id && getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
                )?.path ?? id
          })
        )
      ],
      retry,
      lasting:
        !retry &&
        !(
          result.outcome === 'refused' &&
          result.blockers.some(({ kind }) => kind === 'conversion-pending')
        )
    })
  }
  const [isRestarting, setIsRestarting] = useState(false)
  useRestartCancelled(isRestarting, () => {
    setIsRestarting(false)
    showProblem({ outcome: 'refused', blockers: [{ kind: 'conversion-pending' }] })
  })
  const convert = async (): Promise<void> => {
    if (!request || !drivePath) {
      return
    }
    const worktrees = step.kind === 'worktrees' ? step.paths : undefined
    setStep({ kind: 'converting', worktrees })
    let result: WslDriveUncConversionResult
    try {
      result = await window.api.wslDriveUnc.convert({
        ...request,
        ...(worktrees ? { acceptWorktreeLinks: worktrees } : {})
      })
    } catch {
      setStep({ kind: 'idle' })
      toast.error(t('wslDriveUnc.failed', 'Orca could not convert this project.'))
      return
    }
    if (result.outcome === 'restarting') {
      setIsRestarting(true)
      toast(t('wslDriveUnc.restarting', 'Restarting Orca to convert this project…'))
      return
    }
    if (result.outcome === 'confirm-worktree-links') {
      setStep({ kind: 'worktrees', paths: result.paths })
      return
    }
    showProblem(result)
  }
  const linkedWorktrees =
    step.kind === 'worktrees'
      ? step.paths
      : step.kind === 'converting'
        ? (step.worktrees ?? null)
        : null
  return { step, setStep, convert, linkedWorktrees }
}
