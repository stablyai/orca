import { useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  WslDriveUncConversionRequest,
  WslDriveUncConversionResult
} from '../../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import {
  wslDriveUncConversionMessages,
  wslDriveUncConversionRetryable
} from './wsl-drive-unc-conversion-copy'

export type WslDriveUncConversionStep =
  | { kind: 'idle' }
  | { kind: 'review' }
  | { kind: 'converting' }
  /** WSL Git worktrees the conversion points at Windows paths; the next convert accepts them. */
  | { kind: 'worktrees'; paths: string[] }
  | { kind: 'problem'; messages: string[]; retry: boolean }

/**
 * Converts UNC Windows-drive projects to `drivePath` (D1c) only when the user confirms; success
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
} {
  const t = useTranslate()
  const [step, setStep] = useState<WslDriveUncConversionStep>({ kind: 'idle' })
  const convert = async (): Promise<void> => {
    if (!request || !drivePath) {
      return
    }
    const acceptWorktreeLinks = step.kind === 'worktrees'
    setStep({ kind: 'converting' })
    let result: WslDriveUncConversionResult
    try {
      result = await window.api.wslDriveUnc.convert({ ...request, acceptWorktreeLinks })
    } catch {
      setStep({ kind: 'idle' })
      toast.error(t('wslDriveUnc.failed', 'Orca could not convert this project.'))
      return
    }
    if (result.outcome === 'restarting') {
      toast(t('wslDriveUnc.restarting', 'Restarting Orca to convert this project…'))
      return
    }
    if (result.outcome === 'confirm-worktree-links') {
      setStep({ kind: 'worktrees', paths: result.paths })
      return
    }
    setStep({
      kind: 'problem',
      // Two repos refused alike read as one line.
      messages: [
        ...new Set(
          wslDriveUncConversionMessages(result, drivePath, { distro: request.distro, offline })
        )
      ],
      retry: wslDriveUncConversionRetryable(result)
    })
  }
  return { step, setStep, convert }
}
