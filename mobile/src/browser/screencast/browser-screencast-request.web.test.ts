import { describe, expect, it } from 'vitest'
import { BRIDGE_MAX_MESSAGE_BYTES } from '../../mobile-web-shell/bridge/protocol/bridge-caps'
import {
  base64Characters,
  binaryEventEnvelopeBytes,
  buildMobileBrowserScreencastRequest,
  mobileBrowserFrameAreaBudget,
  WORST_CASE_JPEG_BYTES_PER_PIXEL
} from './browser-screencast-request.web'
import { shouldSizeDesktopBrowserToPane } from './browser-screencast-request-parameters'

const worstCaseBridgeBytes = (w: number, h: number) =>
  binaryEventEnvelopeBytes() + base64Characters(Math.ceil(w * h * WORST_CASE_JPEG_BYTES_PER_PIXEL))

describe('mobile browser web-shell screencast sizing and 640 KiB bridge budget', () => {
  it('keeps phone and Slide Over web mode host-sized while fitting mobile mode to pane', () => {
    const narrowCases = [
      ['phone portrait', { width: 390, height: 760 }, { width: 390, height: 844 }, 3],
      ['phone landscape', { width: 852, height: 340 }, { width: 932, height: 430 }, 3],
      ['iPad Slide Over', { width: 375, height: 740 }, { width: 375, height: 820 }, 2]
    ] as const

    for (const [name, layout, win, dpr] of narrowCases) {
      expect(shouldSizeDesktopBrowserToPane(layout, win), name).toBe(false)
      expect(
        buildMobileBrowserScreencastRequest(layout, dpr, 'web', win)?.viewportWidth,
        name
      ).toBeUndefined()
    }

    const phoneMobile = buildMobileBrowserScreencastRequest(
      { width: 390, height: 760 },
      3,
      'mobile',
      { width: 390, height: 844 }
    )
    expect(phoneMobile).toMatchObject({ viewportWidth: 390, viewportHeight: 760, mobile: true })
    expect(phoneMobile!.maxWidth * phoneMobile!.maxHeight).toBeLessThanOrEqual(
      mobileBrowserFrameAreaBudget()
    )
  })

  it('sizes iPad and external-display web panes with mobile: false inside the 640 KiB bridge cap', () => {
    const wideCases = [
      ['iPad mini portrait', { width: 744, height: 1000 }, { width: 744, height: 1133 }, 2],
      [
        'iPad Air 11" landscape + sidebar',
        { width: 840, height: 700 },
        { width: 1180, height: 820 },
        2
      ],
      ['iPad landscape + keyboard', { width: 840, height: 360 }, { width: 1180, height: 820 }, 2],
      ['iPad Pro 13" landscape', { width: 1366, height: 950 }, { width: 1366, height: 1024 }, 2],
      [
        '1080p external display (1x)',
        { width: 1920, height: 980 },
        { width: 1920, height: 1080 },
        1
      ],
      [
        '1440p external display (2x)',
        { width: 2560, height: 1300 },
        { width: 2560, height: 1440 },
        2
      ],
      [
        'extreme wide short tablet pane',
        { width: 2400, height: 250 },
        { width: 2400, height: 900 },
        2
      ]
    ] as const

    const areaBudget = mobileBrowserFrameAreaBudget()
    for (const [name, layout, win, dpr] of wideCases) {
      expect(shouldSizeDesktopBrowserToPane(layout, win), name).toBe(true)
      const req = buildMobileBrowserScreencastRequest(layout, dpr, 'web', win)!
      expect(req, name).toMatchObject({
        viewportWidth: layout.width,
        viewportHeight: layout.height,
        mobile: false
      })
      expect(req.deviceScaleFactor, name).toBeGreaterThanOrEqual(1)
      expect(req.deviceScaleFactor, name).toBeLessThanOrEqual(dpr)
      expect(req.maxWidth * req.maxHeight, name).toBeLessThanOrEqual(areaBudget)
      expect(worstCaseBridgeBytes(req.maxWidth, req.maxHeight), name).toBeLessThanOrEqual(
        BRIDGE_MAX_MESSAGE_BYTES
      )
    }
  })
})
