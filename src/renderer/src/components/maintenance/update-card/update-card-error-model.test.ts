import { describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import type { Translate } from '@/i18n/use-translate'
import { buildUpdateCardErrorModel } from './update-card-error-model'

const t: Translate = (_key, fallback) => fallback

function buildModel(status: UpdateStatus, onRecheck = vi.fn()) {
  return buildUpdateCardErrorModel(
    {
      status,
      isLocalBuild: false,
      cachedVersion: null,
      installError: null,
      compatibilityRelaunching: false,
      compatibilitySetupError: null,
      onChooseLocalBuild: vi.fn(),
      onEnableHttp1Compatibility: vi.fn(),
      onRetryDownload: vi.fn(),
      onRecheck,
      onInstallRetry: vi.fn(),
      onQuitToInstall: vi.fn()
    },
    t
  )
}

describe('buildUpdateCardErrorModel', () => {
  it('shows a pending release as a neutral wait with a re-check', () => {
    const onRecheck = vi.fn()
    const model = buildModel(
      { state: 'error', message: 'release files pending', messageCode: 'releaseNotReady' },
      onRecheck
    )
    expect(model?.variant).toBe('waiting')
    expect(model?.closeKind).toBe('dismiss')
    expect(model?.title).toBe('No update yet')
    expect(model?.primaryAction?.label).toBe('Re-check')
    model?.primaryAction?.onClick()
    expect(onRecheck).toHaveBeenCalledOnce()
  })

  it('still shows a plain check failure as an error', () => {
    const model = buildModel({ state: 'error', message: 'net::ERR_INTERNET_DISCONNECTED' })
    expect(model?.variant).toBeUndefined()
    expect(model?.closeKind).toBeUndefined()
    expect(model?.title).toBe('Update Check Failed')
  })
})
