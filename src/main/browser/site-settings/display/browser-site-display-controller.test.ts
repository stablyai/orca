import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: () => tmpdir()
  }
}))

import { BrowserSiteDisplayController } from './browser-site-display-controller'
import {
  configureBrowserSiteDisplayStore,
  getBrowserSiteDisplay
} from './browser-site-display-store'

class FakeGuest extends EventEmitter {
  private static nextId = 1
  readonly id = FakeGuest.nextId++
  zoomLevel = 0
  zoomMode = 'default'
  executedScripts: string[] = []
  private currentUrl: string

  constructor(url: string) {
    super()
    this.currentUrl = url
  }

  isDestroyed = (): boolean => false
  isLoadingMainFrame = (): boolean => false
  getURL = (): string => this.currentUrl
  setURL = (url: string): void => {
    this.currentUrl = url
  }
  getZoomLevel = (): number => this.zoomLevel
  setZoomLevel = (level: number): void => {
    this.zoomLevel = level
  }
  setZoomMode = (mode: string): void => {
    this.zoomMode = mode
  }
  executeJavaScriptInIsolatedWorld = (
    _worldId: number,
    scripts: { code: string }[]
  ): Promise<undefined> => {
    for (const script of scripts) {
      this.executedScripts.push(script.code)
    }
    return Promise.resolve(undefined)
  }
}

const asWebContents = (guest: FakeGuest): Electron.WebContents =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: FakeGuest implements the WebContents surface exercised by BrowserSiteDisplayController.
  guest as unknown as Electron.WebContents

describe('BrowserSiteDisplayController local file isolation', () => {
  let profileDir: string
  let controller: BrowserSiteDisplayController

  beforeEach(() => {
    profileDir = mkdtempSync(join(tmpdir(), 'orca-site-display-test-'))
    configureBrowserSiteDisplayStore(profileDir)
    controller = new BrowserSiteDisplayController()
  })

  afterEach(() => {
    rmSync(profileDir, { recursive: true, force: true })
  })

  it('zooms only guests on the same local file and leaves other local files unchanged', () => {
    const fileA = new FakeGuest('file:///Users/x/artifacts-design.html')
    const fileAAnchor = new FakeGuest('file:///Users/x/artifacts-design.html?v=2#section')
    const fileB = new FakeGuest('file:///Users/x/practice-exam.html')

    controller.onGuestRegistered(asWebContents(fileA), 'default')
    controller.onGuestRegistered(asWebContents(fileAAnchor), 'default')
    controller.onGuestRegistered(asWebContents(fileB), 'default')

    const zoomedA = controller.zoomPage(fileA.id, 'in')
    expect(zoomedA?.site).toBe('file:///Users/x/artifacts-design.html')
    expect(zoomedA?.siteHasZoom).toBe(true)
    expect(fileA.getZoomLevel()).toBeCloseTo(Math.log(1.1) / Math.log(1.2), 6)
    expect(fileAAnchor.getZoomLevel()).toBeCloseTo(fileA.getZoomLevel(), 6)
    expect(fileB.getZoomLevel()).toBe(0)
    expect(controller.getPageDisplay(fileB.id)?.siteHasZoom).toBe(false)

    const zoomedB = controller.zoomPage(fileB.id, 'out')
    expect(zoomedB?.site).toBe('file:///Users/x/practice-exam.html')
    expect(fileB.getZoomLevel()).toBeCloseTo(Math.log(0.9) / Math.log(1.2), 6)
    expect(fileA.getZoomLevel()).toBeCloseTo(Math.log(1.1) / Math.log(1.2), 6)
  })

  it('keeps zoom across same-file anchor navigation and switches zoom when navigating to another file', () => {
    const guest = new FakeGuest('file:///Users/x/artifacts-design.html')
    controller.onGuestRegistered(asWebContents(guest), 'default')

    const zoomed = controller.zoomPage(guest.id, 'in')
    const savedLevel = zoomed?.zoomLevel ?? 0
    expect(savedLevel).toBeGreaterThan(0)

    guest.setURL('file:///Users/x/artifacts-design.html#appendix')
    controller.onMainFrameNavigationCommitted(guest.id)
    expect(guest.getZoomLevel()).toBeCloseTo(savedLevel, 6)

    guest.setURL('file:///Users/x/practice-exam.html')
    controller.onMainFrameNavigationCommitted(guest.id)
    expect(guest.getZoomLevel()).toBe(0)
  })

  it('ignores and drops legacy shared file:// entries while keeping website entries', () => {
    const zoom125 = Math.log(1.25) / Math.log(1.2)
    writeFileSync(
      join(profileDir, 'browser-site-display.json'),
      JSON.stringify({
        version: 1,
        profiles: {
          default: {
            'file://': { zoomLevel: zoom125 },
            'example.com': { zoomLevel: zoom125 }
          }
        }
      })
    )

    expect(getBrowserSiteDisplay('default', 'file://')).toEqual({})
    expect(getBrowserSiteDisplay('default', 'example.com').zoomLevel).toBeCloseTo(zoom125, 6)

    const fileGuest = new FakeGuest('file:///Users/x/artifacts-design.html')
    controller.onGuestRegistered(asWebContents(fileGuest), 'default')
    expect(fileGuest.getZoomLevel()).toBe(0)

    controller.zoomPage(fileGuest.id, 'in')
    const persisted = JSON.parse(
      readFileSync(join(profileDir, 'browser-site-display.json'), 'utf-8')
    )
    expect(persisted.profiles.default['file://']).toBeUndefined()
    expect(persisted.profiles.default['example.com'].zoomLevel).toBeCloseTo(zoom125, 6)
    expect(persisted.profiles.default['file:///Users/x/artifacts-design.html']).toBeDefined()
  })

  it('applies fit-width script only when the page matches the expected file URL', () => {
    const fileA = new FakeGuest('file:///Users/x/artifacts-design.html')
    controller.onGuestRegistered(asWebContents(fileA), 'default')
    controller.setFitWidth(fileA.id, true)

    const script = fileA.executedScripts.at(-1)
    expect(script).toBeDefined()

    const runAgainst = (href: string): boolean => {
      const styleValues = new Map<string, string>()
      const root = {
        isConnected: true,
        clientWidth: 500,
        scrollWidth: 1000,
        style: {
          getPropertyValue: (prop: string) => styleValues.get(prop) ?? '',
          getPropertyPriority: () => '',
          setProperty: (prop: string, value: string) => {
            styleValues.set(prop, value)
          },
          removeProperty: (prop: string) => {
            styleValues.delete(prop)
          }
        }
      }
      const sandboxWindow: Record<string, unknown> = {
        scrollX: 0,
        scrollY: 0,
        scrollTo: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }
      runInNewContext(script!, {
        URL,
        location: { href },
        window: sandboxWindow,
        document: {
          documentElement: root,
          scrollingElement: root,
          hidden: false,
          addEventListener: () => {},
          removeEventListener: () => {}
        },
        getComputedStyle: () => ({ zoom: styleValues.get('zoom') ?? '1' }),
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {}
      })
      return '__orcaFitWidth' in sandboxWindow
    }

    expect(runAgainst('file:///Users/x/artifacts-design.html?q=1#top')).toBe(true)
    expect(runAgainst('file:///Users/x/practice-exam.html')).toBe(false)
  })
})
