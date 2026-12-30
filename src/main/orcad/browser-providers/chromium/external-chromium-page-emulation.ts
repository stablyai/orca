import {
  buildCdpEmulatedMediaFeatures,
  formatBrowserSetMediaResult,
  hasAnyBrowserMediaEmulation,
  mergeBrowserMediaEmulation,
  parseBrowserSetMediaInput,
  parseBrowserSetTimezoneInput,
  type BrowserMediaEmulationState,
  type BrowserSetMediaInput,
  type BrowserSetMediaResult,
  type BrowserSetTimezoneInput,
  type BrowserSetTimezoneResult
} from '#shared/browser/automation/browser-page-emulation'
import { BrowserError } from '../../../browser/browser-error'
import type { ExternalChromiumBrowserSession } from './external-chromium-browser-session'
import {
  openExternalChromiumPageCdpSession,
  type ExternalChromiumPageCdpSession
} from './external-chromium-page-cdp'
import type { PageInputSession } from './external-chromium-page-input'

type OpenExternalChromiumPageCdpSession = (
  session: PageInputSession,
  browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
  agentPageId: string
) => Promise<ExternalChromiumPageCdpSession>

type ExternalChromiumPageEmulationEntry = {
  media: BrowserMediaEmulationState
  timezone?: string
  cdpSession: ExternalChromiumPageCdpSession | null
}

function hasAnyOverrides(entry: ExternalChromiumPageEmulationEntry): boolean {
  return hasAnyBrowserMediaEmulation(entry.media) || entry.timezone !== undefined
}

function readMediaInput(params: Record<string, unknown>): BrowserSetMediaInput {
  return {
    colorScheme: typeof params.colorScheme === 'string' ? params.colorScheme : undefined,
    reducedMotion: typeof params.reducedMotion === 'string' ? params.reducedMotion : undefined,
    forcedColors: typeof params.forcedColors === 'string' ? params.forcedColors : undefined,
    reset: typeof params.reset === 'boolean' ? params.reset : undefined
  }
}

function readTimezoneInput(params: Record<string, unknown>): BrowserSetTimezoneInput {
  return {
    timezone: typeof params.timezone === 'string' ? params.timezone : undefined,
    reset: typeof params.reset === 'boolean' ? params.reset : undefined
  }
}

/** Holds one persistent CDP session per emulated page so Chromium keeps media/timezone across commands and loads. */
export class ExternalChromiumPageEmulation {
  private readonly pages = new Map<string, ExternalChromiumPageEmulationEntry>()
  private readonly openSession: OpenExternalChromiumPageCdpSession

  constructor(
    openSession: OpenExternalChromiumPageCdpSession = (session, browser, agentPageId) =>
      openExternalChromiumPageCdpSession(session, browser, agentPageId, { persistent: true })
  ) {
    this.openSession = openSession
  }

  async setMedia(
    session: PageInputSession,
    browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
    agentPageId: string,
    params: Record<string, unknown>
  ): Promise<BrowserSetMediaResult> {
    const parsed = parseBrowserSetMediaInput(readMediaInput(params))
    if (!parsed.ok) {
      throw new BrowserError('invalid_argument', parsed.message)
    }
    const existing = this.pages.get(agentPageId)
    const entry: ExternalChromiumPageEmulationEntry = existing ?? {
      media: {},
      cdpSession: null
    }
    const nextMedia = mergeBrowserMediaEmulation(entry.media, parsed.patch)
    const cdpSession = await this.ensureSession(session, browser, agentPageId, entry, {
      reapplyMedia: false,
      reapplyTimezone: true
    })
    const features = buildCdpEmulatedMediaFeatures(nextMedia)
    try {
      await cdpSession.send('Emulation.setEmulatedMedia', { features })
    } catch (error) {
      if (cdpSession !== entry.cdpSession) {
        cdpSession.close(true)
      }
      if (!hasAnyOverrides(entry)) {
        this.pages.delete(agentPageId)
      }
      throw error
    }
    entry.media = nextMedia
    entry.cdpSession = cdpSession
    this.finalizeEntry(agentPageId, entry)
    return formatBrowserSetMediaResult(nextMedia, parsed.patch.resetAll)
  }

  async setTimezone(
    session: PageInputSession,
    browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
    agentPageId: string,
    params: Record<string, unknown>
  ): Promise<BrowserSetTimezoneResult> {
    const parsed = parseBrowserSetTimezoneInput(readTimezoneInput(params))
    if (!parsed.ok) {
      throw new BrowserError('invalid_argument', parsed.message)
    }
    const existing = this.pages.get(agentPageId)
    const entry: ExternalChromiumPageEmulationEntry = existing ?? {
      media: {},
      cdpSession: null
    }
    const nextTimezone = parsed.timezone ?? undefined
    const cdpSession = await this.ensureSession(session, browser, agentPageId, entry, {
      reapplyMedia: true,
      reapplyTimezone: false
    })
    try {
      await cdpSession.send('Emulation.setTimezoneOverride', {
        timezoneId: nextTimezone ?? ''
      })
    } catch (error) {
      if (cdpSession !== entry.cdpSession) {
        cdpSession.close(true)
      }
      if (!hasAnyOverrides(entry)) {
        this.pages.delete(agentPageId)
      }
      throw error
    }
    entry.timezone = nextTimezone
    entry.cdpSession = cdpSession
    this.finalizeEntry(agentPageId, entry)
    return nextTimezone ? { timezone: nextTimezone } : { reset: true }
  }

  async reapplyIfDisconnected(
    session: PageInputSession,
    browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
    agentPageId: string
  ): Promise<void> {
    const entry = this.pages.get(agentPageId)
    if (!entry || !hasAnyOverrides(entry)) {
      return
    }
    if (entry.cdpSession?.isOpen()) {
      return
    }
    const cdpSession = await this.ensureSession(session, browser, agentPageId, entry, {
      reapplyMedia: true,
      reapplyTimezone: true
    })
    entry.cdpSession = cdpSession
  }

  deletePage(agentPageId: string, terminate = false): void {
    const entry = this.pages.get(agentPageId)
    if (!entry) {
      return
    }
    this.pages.delete(agentPageId)
    entry.cdpSession?.close(terminate)
    entry.cdpSession = null
  }

  clear(terminate = false): void {
    for (const entry of this.pages.values()) {
      entry.cdpSession?.close(terminate)
      entry.cdpSession = null
    }
    this.pages.clear()
  }

  private async ensureSession(
    session: PageInputSession,
    browser: Pick<ExternalChromiumBrowserSession, 'readTabs'>,
    agentPageId: string,
    entry: ExternalChromiumPageEmulationEntry,
    reapply: { reapplyMedia: boolean; reapplyTimezone: boolean }
  ): Promise<ExternalChromiumPageCdpSession> {
    if (entry.cdpSession?.isOpen()) {
      return entry.cdpSession
    }
    entry.cdpSession?.close(true)
    entry.cdpSession = null
    const fresh = await this.openSession(session, browser, agentPageId)
    try {
      if (reapply.reapplyMedia && hasAnyBrowserMediaEmulation(entry.media)) {
        await fresh.send('Emulation.setEmulatedMedia', {
          features: buildCdpEmulatedMediaFeatures(entry.media)
        })
      }
      if (reapply.reapplyTimezone && entry.timezone !== undefined) {
        await fresh.send('Emulation.setTimezoneOverride', {
          timezoneId: entry.timezone
        })
      }
    } catch (error) {
      fresh.close(true)
      throw error
    }
    return fresh
  }

  private finalizeEntry(agentPageId: string, entry: ExternalChromiumPageEmulationEntry): void {
    if (hasAnyOverrides(entry)) {
      this.pages.set(agentPageId, entry)
      return
    }
    this.pages.delete(agentPageId)
    entry.cdpSession?.close(false)
    entry.cdpSession = null
  }
}
