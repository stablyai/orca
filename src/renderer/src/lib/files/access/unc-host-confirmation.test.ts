// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatUncHostNotAllowedMessage,
  isUncHostAccessCancelledError,
  UncHostAccessCancelledError
} from '../../../../../shared/file-access/local-file-access'
import { clearCancelledUncHostsForTest, withUncHostConfirmation } from './unc-host-confirmation'
import { shouldRetryFileLoadError } from '@/components/editor/loading/useEditorPanelFileLoadRetry'

afterEach(() => {
  clearCancelledUncHostsForTest()
  vi.restoreAllMocks()
})

describe('UNC host confirmation retry and sticky cancel invariants', () => {
  it('marks cancelled UNC errors non-retryable and keeps background cancel sticky until explicit approval', async () => {
    const confirmUncHostAccess = vi.fn().mockResolvedValueOnce('cancel')
    vi.stubGlobal('window', {
      api: { shell: { confirmUncHostAccess } }
    })

    let approved = false
    const readOp = async () => {
      if (!approved) {
        throw new Error(formatUncHostNotAllowedMessage('nas.corp'))
      }
      return 'ok'
    }

    // First background/restored-tab read prompts once and cancels.
    const firstErr = await withUncHostConfirmation(readOp, { stickyCancel: true }).catch(
      (err: unknown) => err
    )
    expect(isUncHostAccessCancelledError(firstErr)).toBe(true)
    expect(shouldRetryFileLoadError(firstErr instanceof Error ? firstErr.message : '')).toBe(false)
    expect(shouldRetryFileLoadError(new UncHostAccessCancelledError('nas.corp').message)).toBe(
      false
    )
    expect(confirmUncHostAccess).toHaveBeenCalledTimes(1)

    // Subsequent background retries for the same host do NOT re-prompt.
    const secondErr = await withUncHostConfirmation(readOp, { stickyCancel: true }).catch(
      (err: unknown) => err
    )
    expect(isUncHostAccessCancelledError(secondErr)).toBe(true)
    expect(confirmUncHostAccess).toHaveBeenCalledTimes(1)

    // An explicit user click still prompts and clears sticky cancel once approved.
    confirmUncHostAccess.mockImplementationOnce(async () => {
      approved = true
      return 'allow-once'
    })
    await expect(withUncHostConfirmation(readOp)).resolves.toBe('ok')
    expect(confirmUncHostAccess).toHaveBeenCalledTimes(2)
  })
})
