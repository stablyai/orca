import { useEffect, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import {
  browserSiteDisplayKey,
  type BrowserPageSiteDisplay,
  type BrowserSiteColorScheme
} from '../../../../../../shared/browser/site-settings/browser-site-display'
import type { BrowserPageZoomDirection } from '../../../../../../shared/browser/site-settings/browser-page-zoom'
import {
  addBrowserPageSiteDisplayListener,
  publishBrowserPageSiteDisplay
} from '../../host-guest/viewport/browser-page-zoom'
import type { BrowserPageSiteDisplaySource } from './browser-page-site-display-source'

/** The page's current zoom, color scheme, and fit-width, re-read per URL because all belong to the site. */
export function useBrowserPageSiteDisplay(
  browserPageId: string,
  source: BrowserPageSiteDisplaySource | null,
  url: string,
  enabled: boolean
): BrowserPageSiteDisplay | null {
  const [display, setDisplay] = useState<BrowserPageSiteDisplay | null>(null)
  useEffect(() => {
    if (!enabled || !source) {
      return
    }
    let current = true
    let seq = 0
    const urlSite = browserSiteDisplayKey(url)
    let site: string | null = urlSite
    const show = (next: BrowserPageSiteDisplay | null): void => {
      if (current) {
        site = next?.site ?? urlSite
        setDisplay(next)
      }
    }
    const read = (): void => {
      seq = seq + 1
      const requestSeq = seq
      void source.read().then(
        (next) => {
          if (requestSeq === seq) {
            show(next)
          }
        },
        () => undefined
      )
    }
    read()
    // Sibling panes on the same site share its settings; re-read since the profile may differ.
    const removeListener = addBrowserPageSiteDisplayListener(
      browserPageId,
      (next) => {
        seq = seq + 1
        show(next)
      },
      (other) => {
        if (site && other?.site === site) {
          read()
        }
      }
    )
    return () => {
      current = false
      removeListener()
    }
  }, [browserPageId, source, url, enabled])
  return enabled && source ? display : null
}

/** Menu-scoped site display state: fresh on every open, resilient to out-of-order reads, publishes mutations even after close. */
export function useBrowserMenuSiteDisplay(
  browserPageId: string,
  source: BrowserPageSiteDisplaySource | null,
  menuOpen: boolean
): {
  siteDisplay: BrowserPageSiteDisplay | null
  zoomPage: ((direction: BrowserPageZoomDirection) => void) | null
  setSiteColorScheme: ((colorScheme: BrowserSiteColorScheme | null) => void) | null
  setSiteFitWidth: ((fitWidth: boolean) => void) | null
} {
  const [display, setDisplay] = useState<BrowserPageSiteDisplay | null>(null)
  const mountedRef = useMountedRef()
  const menuOpenRef = useRef(menuOpen)
  const readSeqRef = useRef(0)
  const actionSeqRef = useRef(0)

  useEffect(() => {
    menuOpenRef.current = menuOpen
    if (!menuOpen || !source) {
      readSeqRef.current += 1
      return
    }
    let active = true
    let site: string | null = null
    const apply = (next: BrowserPageSiteDisplay | null): void => {
      if (!active || !mountedRef.current) {
        return
      }
      site = next?.site ?? null
      setDisplay(next)
    }
    const read = (syncOwnChips: boolean): void => {
      const mySeq = ++readSeqRef.current
      void source.read().then(
        (next) => {
          if (active && mySeq === readSeqRef.current) {
            apply(next)
            if (syncOwnChips) {
              // Refresh this pane's chips without broadcasting to sibling panes.
              publishBrowserPageSiteDisplay({ browserPageId, display: next, broadcast: false })
            }
          }
        },
        () => undefined
      )
    }
    // Why on open: the site changes with every navigation and keyboard zoom, so a cached value goes stale.
    read(true)
    const removeListener = addBrowserPageSiteDisplayListener(
      browserPageId,
      (next) => {
        readSeqRef.current += 1
        apply(next)
      },
      (other) => {
        if (!site || other?.site === site) {
          read(false)
        }
      }
    )
    return () => {
      active = false
      readSeqRef.current += 1
      setDisplay(null)
      removeListener()
    }
  }, [browserPageId, menuOpen, mountedRef, source])

  const siteDisplayAction = <T>(
    change: ((value: T) => Promise<BrowserPageSiteDisplay | null>) | undefined
  ): ((value: T) => void) | null =>
    change
      ? (value) => {
          const myAction = ++actionSeqRef.current
          void change(value).then(
            (next) => {
              if (myAction !== actionSeqRef.current) {
                return
              }
              // Only supersede in-flight reads once the mutation lands, so a rejection cannot blank the menu.
              readSeqRef.current += 1
              // Tell the address field's chips and sibling panes too, even if clicking the item closed the menu.
              publishBrowserPageSiteDisplay({ browserPageId, display: next })
              if (mountedRef.current && menuOpenRef.current) {
                setDisplay(next)
              }
            },
            () => {
              // A rejected latest action may have superseded an earlier success; re-sync this pane from the host.
              if (!mountedRef.current || myAction !== actionSeqRef.current || !source) {
                return
              }
              const myRead = ++readSeqRef.current
              void source.read().then(
                (next) => {
                  if (
                    !mountedRef.current ||
                    myAction !== actionSeqRef.current ||
                    myRead !== readSeqRef.current
                  ) {
                    return
                  }
                  publishBrowserPageSiteDisplay({ browserPageId, display: next, broadcast: false })
                  if (menuOpenRef.current) {
                    setDisplay(next)
                  }
                },
                () => undefined
              )
            }
          )
        }
      : null

  return {
    siteDisplay: menuOpen ? display : null,
    zoomPage: siteDisplayAction(source?.zoom),
    setSiteColorScheme: siteDisplayAction(source?.setColorScheme),
    setSiteFitWidth: siteDisplayAction(source?.setFitWidth)
  }
}
