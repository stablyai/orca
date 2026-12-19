import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import type { MobileLinkOpenMode } from '../../storage/preferences'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useOpenUrlInOrca } from '../tab-navigation/use-open-url-in-orca'
import { MobileLinkActionSheet } from './MobileLinkActionSheet'
import { openMobileWebLink } from './mobile-web-link-open'
import { isHostLocalBrowserUrl, phoneOpenableBrowserUrl } from './phone-openable-browser-url'

const openExternalLinkMock = vi.hoisted(() => vi.fn(async (_url: string) => true))
let mockBinaryScreencastGranted = true

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('../../platform/external-links/external-link', () => ({
  canOpenExternalLink: (url: string) => /^https?:\/\//i.test(url) && url.length <= 2048,
  openExternalLink: openExternalLinkMock
}))
vi.mock('../screencast/use-browser-binary-screencast-grant', () => ({
  useBrowserBinaryScreencastGrant: () => mockBinaryScreencastGranted
}))
vi.mock('../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: vi.fn(async () => {}) })
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate
}))
vi.mock('lucide-react-native', () => ({
  Copy: 'Copy',
  ExternalLink: 'ExternalLink',
  Globe: 'Globe'
}))
const capturedActionSheets: Array<{
  actions?: ReadonlyArray<{ id: string; label: string }>
  message?: string
}> = []

vi.mock('../../components/sheets/ActionSheetModal', () => ({
  ActionSheetModal: (props: {
    actions?: ReadonlyArray<{ id: string; label: string }>
    message?: string
  }) => {
    capturedActionSheets.push(props)
    return createElement('ActionSheetModalProbe', props)
  }
}))

let renderer: ReactTestRenderer | null = null

beforeEach(() => {
  openExternalLinkMock.mockClear()
  capturedActionSheets.length = 0
  mockBinaryScreencastGranted = true
})

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

describe('loopback URL guard & dual host+bridge screencast capability gate', () => {
  it('classifies loopback and wildcard host URLs as non-phone-openable while keeping public URLs openable', () => {
    for (const localUrl of [
      'http://localhost:3000/dashboard',
      'http://localhost.:3000/dashboard',
      'https://app.localhost:5173',
      'https://app.localhost.:5173',
      'http://127.0.0.1:8080/api',
      'http://127.0.0.1.:8080/api',
      'http://127.0.0.2:9000',
      'http://[::1]:3000/',
      'http://[::ffff:127.0.0.1]:4000/',
      'http://0.0.0.0:5000/',
      'http://[::]:8000/'
    ]) {
      expect(isHostLocalBrowserUrl(localUrl)).toBe(true)
      expect(phoneOpenableBrowserUrl(localUrl)).toBeNull()
    }

    expect(isHostLocalBrowserUrl('https://example.com/docs')).toBe(false)
    expect(phoneOpenableBrowserUrl('https://example.com/docs')).toBe('https://example.com/docs')
    expect(isHostLocalBrowserUrl('https://example.com./docs')).toBe(false)
    expect(phoneOpenableBrowserUrl('https://example.com./docs')).toBe('https://example.com./docs')
  })

  it('requires BOTH host browserScreencastSupported and native screencastBinary grant in useOpenUrlInOrca', () => {
    const createSpy = vi.fn(async (_url?: string) => true)
    let resolvedOpenInOrca: ((url: string) => void) | undefined

    function Probe(props: { hostSupported: boolean | null }) {
      resolvedOpenInOrca = useOpenUrlInOrca({
        client: mountFixture<RpcClient>({}),
        presentedConnState: 'connected',
        isFloatingWorkspaceRoute: false,
        browserScreencastSupported: props.hostSupported,
        browserHostSupport: {
          floatingWorkspace: true,
          certificateTrust: true,
          stop: true,
          hardReload: true,
          pagePrompts: true
        },
        handleCreateBrowserRef: { current: createSpy }
      })
      return null
    }

    // 1. Both host + native grant ready -> available
    mockBinaryScreencastGranted = true
    act(() => {
      renderer = create(createElement(Probe, { hostSupported: true }))
    })
    expect(resolvedOpenInOrca).toBeTypeOf('function')

    // 2. Host ready, native screencastBinary grant missing -> undefined
    mockBinaryScreencastGranted = false
    act(() => {
      renderer!.update(createElement(Probe, { hostSupported: true }))
    })
    expect(resolvedOpenInOrca).toBeUndefined()

    // 3. Native grant present, host renderer unavailable (Desktop Quit / old host) -> undefined
    mockBinaryScreencastGranted = true
    act(() => {
      renderer!.update(createElement(Probe, { hostSupported: false }))
    })
    expect(resolvedOpenInOrca).toBeUndefined()
  })

  it('enforces the full loopback vs public URL matrix across (ask / orca-browser / phone-browser) × (ready / host unavailable / grant missing)', () => {
    const modes: readonly MobileLinkOpenMode[] = ['ask', 'orca-browser', 'phone-browser']
    const stackStates = [
      { name: 'ready', hostSupported: true, binaryGranted: true },
      { name: 'host-unavailable', hostSupported: false, binaryGranted: true },
      { name: 'grant-missing', hostSupported: true, binaryGranted: false }
    ] as const
    const loopbackUrls = [
      'http://localhost:3000',
      'http://127.0.0.1:5173',
      'http://[::1]:8080',
      'http://0.0.0.0:4000'
    ]
    const publicUrl = 'https://example.com/guide'

    for (const stack of stackStates) {
      mockBinaryScreencastGranted = stack.binaryGranted
      for (const mode of modes) {
        // --- Loopback URLs ---
        for (const loopbackUrl of loopbackUrls) {
          openExternalLinkMock.mockClear()
          const openedInOrca: string[] = []
          const askedUrls: string[] = []
          const openInOrca =
            stack.hostSupported && stack.binaryGranted
              ? (u: string) => openedInOrca.push(u)
              : undefined

          openMobileWebLink(loopbackUrl, mode, openInOrca, (u) => askedUrls.push(u))

          // NEVER leak loopback to phone external browser in ANY combination!
          expect(openExternalLinkMock).not.toHaveBeenCalled()

          if (stack.name === 'ready') {
            expect(openedInOrca).toEqual([loopbackUrl])
            expect(askedUrls).toEqual([])
          } else {
            expect(openedInOrca).toEqual([])
            expect(askedUrls).toEqual([loopbackUrl])

            // Verify sheet rendered for blocked loopback has explanation + Copy link, NEVER "Open in system browser".
            capturedActionSheets.length = 0
            act(() => {
              renderer = create(
                createElement(MobileLinkActionSheet, {
                  url: loopbackUrl,
                  openInOrca,
                  onClose: () => {}
                })
              )
            })
            const sheet = capturedActionSheets.at(-1)
            expect(sheet?.actions?.map((a) => a.id)).toEqual(['copyLink'])
            expect(sheet?.message).toBe(
              stack.name === 'grant-missing'
                ? 'Update the Orca app to stream browser tabs here.'
                : "This localhost link runs on your computer and can't open while host browser streaming is unavailable."
            )
            act(() => renderer!.unmount())
            renderer = null
          }
        }

        // --- Public URLs ---
        openExternalLinkMock.mockClear()
        const openedPublicInOrca: string[] = []
        const askedPublicUrls: string[] = []
        const openInOrca =
          stack.hostSupported && stack.binaryGranted
            ? (u: string) => openedPublicInOrca.push(u)
            : undefined

        openMobileWebLink(publicUrl, mode, openInOrca, (u) => askedPublicUrls.push(u))

        if (mode === 'ask') {
          expect(askedPublicUrls).toEqual([publicUrl])
          expect(openedPublicInOrca).toEqual([])
          expect(openExternalLinkMock).not.toHaveBeenCalled()
        } else if (mode === 'orca-browser' && stack.name === 'ready') {
          expect(openedPublicInOrca).toEqual([publicUrl])
          expect(openExternalLinkMock).not.toHaveBeenCalled()
        } else {
          expect(openExternalLinkMock).toHaveBeenCalledWith(publicUrl)
          expect(openedPublicInOrca).toEqual([])
        }
      }
    }
  })

  it('never offers "Open in system browser" in MobileLinkActionSheet for loopback URLs even when openInOrca is available', () => {
    const openInOrca = vi.fn()
    capturedActionSheets.length = 0
    act(() => {
      renderer = create(
        createElement(MobileLinkActionSheet, {
          url: 'http://localhost:3000',
          openInOrca,
          onClose: () => {}
        })
      )
    })
    const sheet = capturedActionSheets.at(-1)
    expect(sheet?.actions?.map((a) => a.id)).toEqual(['openInOrca', 'copyLink'])
    expect(sheet?.message).toBeUndefined()
  })

  it('preserves ask and openInOrca choices for long public HTTPS links above the external-link length cap', () => {
    const longPublicUrl = `https://example.com/oauth?state=${'a'.repeat(2100)}`
    expect(isHostLocalBrowserUrl(longPublicUrl)).toBe(false)
    expect(phoneOpenableBrowserUrl(longPublicUrl)).toBeNull()

    const openedInOrca: string[] = []
    const askedUrls: string[] = []
    const openInOrca = (u: string) => openedInOrca.push(u)

    openMobileWebLink(longPublicUrl, 'orca-browser', openInOrca, (u) => askedUrls.push(u))
    expect(openedInOrca).toEqual([longPublicUrl])
    expect(askedUrls).toEqual([])
    expect(openExternalLinkMock).not.toHaveBeenCalled()

    openedInOrca.length = 0
    openMobileWebLink(longPublicUrl, 'ask', openInOrca, (u) => askedUrls.push(u))
    expect(askedUrls).toEqual([longPublicUrl])
    expect(openExternalLinkMock).not.toHaveBeenCalled()

    askedUrls.length = 0
    openMobileWebLink(longPublicUrl, 'phone-browser', openInOrca, (u) => askedUrls.push(u))
    expect(askedUrls).toEqual([longPublicUrl])
    expect(openExternalLinkMock).not.toHaveBeenCalled()

    capturedActionSheets.length = 0
    act(() => {
      renderer = create(
        createElement(MobileLinkActionSheet, {
          url: longPublicUrl,
          openInOrca,
          onClose: () => {}
        })
      )
    })
    const sheet = capturedActionSheets.at(-1)
    expect(sheet?.actions?.map((a) => a.id)).toEqual(['openInOrca', 'copyLink'])
    expect(sheet?.message).toBeUndefined()
  })
})
