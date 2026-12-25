import { describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import type { Translate } from '@/i18n/use-translate'
import { buildUpdateCardErrorModel } from './update-card-error-model'

const t: Translate = (_key, fallback) => fallback

function buildModel(
  status: UpdateStatus,
  onRecheck = vi.fn(),
  cachedVersion: string | null = null
) {
  return buildUpdateCardErrorModel(
    {
      status,
      isLocalBuild: false,
      cachedVersion,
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

  it.each([
    ['a check', undefined, null],
    ['a known release', undefined, '1.4.320'],
    ['a local build', 'local' as const, null]
  ])('gives the reason and no way around a team policy rejection of %s', (_, source, version) => {
    const model = buildModel(
      {
        state: 'error',
        message: 'Your team manages Orca updates.',
        messageCode: 'teamUpdatePolicy',
        source
      },
      vi.fn(),
      version
    )
    expect(model).toEqual({
      title: 'Install blocked',
      summary: 'Your team manages Orca updates.'
    })
  })

  it('still shows a plain check failure as an error', () => {
    const model = buildModel({ state: 'error', message: 'net::ERR_INTERNET_DISCONNECTED' })
    expect(model?.variant).toBeUndefined()
    expect(model?.closeKind).toBeUndefined()
    expect(model?.title).toBe('Update Check Failed')
  })
})
