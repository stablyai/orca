import { afterEach, describe, expect, it } from 'vitest'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { formatCliUserFacingDetail } from './cli-user-facing-detail'

describe('formatCliUserFacingDetail', () => {
  afterEach(async () => {
    await setRendererUiLanguage('en')
  })

  it('localizes server-managed, AppImage, and WSL status details', async () => {
    await setRendererUiLanguage('zh-Hant')

    expect(
      formatCliUserFacingDetail(
        'CLI registration is managed on the Quibo server, not in the web browser.'
      )
    ).toBe('CLI 註冊由 Quibo 伺服器管理，而非在網頁瀏覽器中進行。')
    expect(
      formatCliUserFacingDetail(
        '/usr/local/bin/orca does not point to the current Quibo AppImage payload.'
      )
    ).toBe('/usr/local/bin/orca 未指向目前的 Quibo AppImage 內容。')
    expect(
      formatCliUserFacingDetail(
        'Ubuntu is no longer an installed WSL distro, so nothing is registered in it.'
      )
    ).toBe('Ubuntu 已不再是已安裝的 WSL 發行版，因此其中沒有任何註冊項目。')
    expect(
      formatCliUserFacingDetail(
        'WSL (Ubuntu) did not respond in time. It may still be starting; refresh to try again.'
      )
    ).toBe('WSL（Ubuntu）未在時限內回應。它可能仍在啟動中；請重新整理後再試一次。')
    expect(
      formatCliUserFacingDetail(
        "Error invoking remote method 'cli:installWsl': WslCliUnreachableError: WSL (Ubuntu) did not respond in time. It may still be starting; try again."
      )
    ).toBe('WSL（Ubuntu）未在時限內回應。它可能仍在啟動中；請再試一次。')
    expect(formatCliUserFacingDetail('Unknown CLI status detail')).toBe('Unknown CLI status detail')
  })
})
