import type {
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult,
  AgentSessionModSite,
  AgentSessionModSiteComponent
} from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { modRewrittenProps } from '../../../../../shared/agent-session/mod-panes/mod-rewritten-props'

type SiteProps = Record<string, unknown>

/** A mod's drawing for one site: the agent's unchecked tree, and those of Orca's props mods rewrote. */
export type ModSiteAnswer = {
  tree: unknown
  props: SiteProps
  /** Each drawn mini-app's plugin, and the hash of its modules. */
  clientModules: Record<string, string>
}

export type ModSiteRequest = AgentSessionModSite & {
  props: SiteProps
  columns: number
  rows: number
}

type Site = {
  request: ModSiteRequest | null
  signature: string
  answer: ModSiteAnswer | null
  answerSignature: string
  listeners: Set<() => void>
  /** Not asked since its props or the mods last changed. */
  stale: boolean
  asking: boolean
}

// Scrolled-away rows keep their drawing, so coming back neither flickers nor changes height.
const MAX_IDLE_SITES = 400
// Claude Code's own bound on a message's text.
const MAX_REQUEST_CHARS = 100_000
// A failed first ask is tried again by the next row drawn after this, not by every row at once.
const RETRY_MS = 10_000

function siteKey({ component, instanceId }: AgentSessionModSite): string {
  return `${component}:${instanceId}`
}

/**
 * What the chat's mods draw at each of its sites. The agent never says which components no mod
 * draws, so one ask per component finds out and its other rows wait for that answer: a chat whose
 * mods leave messages alone sends one request for them, however long it is.
 */
export class ModSiteStore {
  private live = false
  private readonly sites = new Map<string, Site>()
  private readonly undrawn = new Set<AgentSessionModSiteComponent>()
  private readonly drawn = new Set<AgentSessionModSiteComponent>()
  private readonly probing = new Set<AgentSessionModSiteComponent>()
  // Answers to asks sent before the mods changed may not say a component is undrawn.
  private epoch = 0
  // An answer from a process that ended says nothing about the next one's mods.
  private process = 0
  private readonly retryAt = new Map<AgentSessionModSiteComponent, number>()
  // Redraws asked of single sites: an answer from before one may not say its component is undrawn.
  private readonly redraws = new Map<AgentSessionModSiteComponent, number>()

  constructor(
    readonly act: (operation: AgentSessionModPaneOperation) => Promise<AgentSessionModPaneResult>
  ) {}

  /** A process that ends takes its mods' drawings with it. */
  setLive(live: boolean): void {
    if (live === this.live) {
      return
    }
    this.live = live
    this.process += 1
    this.invalidate(null)
    if (!live) {
      for (const site of this.sites.values()) {
        this.settle(site, null)
      }
    }
  }

  /** Null: every site, and which components mods draw may have changed too. */
  invalidate(sites: readonly AgentSessionModSite[] | null): void {
    if (sites === null) {
      this.epoch += 1
      this.undrawn.clear()
      this.probing.clear()
      this.retryAt.clear()
    }
    // A mod that asks for one site again may have begun to draw it.
    for (const { component } of sites ?? []) {
      this.undrawn.delete(component)
      this.retryAt.delete(component)
      this.redraws.set(component, (this.redraws.get(component) ?? 0) + 1)
    }
    const stale =
      sites === null
        ? [...this.sites.values()]
        : sites.flatMap((site) => this.sites.get(siteKey(site)) ?? [])
    for (const site of stale) {
      site.stale = true
    }
    for (const site of stale) {
      this.ask(site)
    }
  }

  request(request: ModSiteRequest): void {
    const site = this.site(request)
    const signature = JSON.stringify([request.props, request.columns, request.rows])
    if (site.signature !== signature) {
      site.signature = signature
      site.request = signature.length > MAX_REQUEST_CHARS ? null : request
      site.stale = true
      if (site.request === null) {
        this.settle(site, null)
      }
    }
    this.ask(site)
  }

  answerOf(address: AgentSessionModSite): ModSiteAnswer | null {
    return this.sites.get(siteKey(address))?.answer ?? null
  }

  subscribe(address: AgentSessionModSite, listener: () => void): () => void {
    const site = this.site(address)
    site.listeners.add(listener)
    return () => {
      site.listeners.delete(listener)
      this.dropIdle()
    }
  }

  private site(address: AgentSessionModSite): Site {
    const key = siteKey(address)
    const site = this.sites.get(key) ?? {
      request: null,
      signature: '',
      answer: null,
      answerSignature: '',
      listeners: new Set<() => void>(),
      stale: true,
      asking: false
    }
    // Moved to the end: the map's order is the order idle sites are dropped in.
    this.sites.delete(key)
    this.sites.set(key, site)
    return site
  }

  private dropIdle(): void {
    let excess = this.sites.size - MAX_IDLE_SITES
    for (const [key, site] of this.sites) {
      if (excess <= 0) {
        return
      }
      if (site.listeners.size === 0 && !site.asking) {
        this.sites.delete(key)
        excess -= 1
      }
    }
  }

  private ask(site: Site): void {
    const { request } = site
    if (!this.live || !site.stale || site.asking || !request || site.listeners.size === 0) {
      return
    }
    const { component } = request
    // The theme's parts are few, each with its own answer, so none speaks for the others.
    if (component === 'Theme') {
      void this.sendThemePart(site, request)
      return
    }
    if (this.undrawn.has(component)) {
      site.stale = false
      this.settle(site, null)
      return
    }
    if (Date.now() < (this.retryAt.get(component) ?? 0)) {
      this.settle(site, null)
      return
    }
    if (!this.drawn.has(component)) {
      if (this.probing.has(component)) {
        return
      }
      this.probing.add(component)
    }
    void this.send(site, request)
  }

  private async sendThemePart(site: Site, request: ModSiteRequest): Promise<void> {
    const { process } = this
    site.stale = false
    site.asking = true
    const result = await this.act({ action: 'render-site', ...request })
    site.asking = false
    if (result.status === 'ok' && this.live && process === this.process && site.request) {
      const drawn = result.tree != null || Object.keys(result.props ?? {}).length > 0
      this.settle(
        site,
        drawn ? { tree: result.tree, props: result.props ?? {}, clientModules: {} } : null
      )
    }
    this.ask(site)
  }

  private async send(site: Site, request: ModSiteRequest): Promise<void> {
    const { component } = request
    const { epoch, process } = this
    const redraws = this.redraws.get(component)
    const waited = !this.drawn.has(component)
    site.stale = false
    site.asking = true
    const result = await this.act({ action: 'render-site', ...request })
    site.asking = false
    if (process !== this.process) {
      this.ask(site)
      return
    }
    const current = epoch === this.epoch && redraws === this.redraws.get(component)
    if (result.status === 'ok' && result.hooked === true) {
      this.drawn.add(component)
      if (this.live && site.request) {
        this.settle(site, {
          tree: result.tree,
          props: modRewrittenProps(request.props, result.props),
          clientModules: result.clientModules ?? {}
        })
      }
    } else if (result.status !== 'ok' && !this.drawn.has(component)) {
      site.stale = true
      if (current) {
        this.retryAt.set(component, Date.now() + RETRY_MS)
      }
      this.settle(site, null)
    } else if (result.status === 'ok') {
      this.drawn.delete(component)
      if (current) {
        this.undrawn.add(component)
      } else {
        site.stale = true
      }
      this.settle(site, null)
    }
    if (epoch === this.epoch) {
      this.probing.delete(component)
    }
    if (!waited && this.drawn.has(component)) {
      this.ask(site)
      return
    }
    // Rows that waited for this answer, and this one if it went stale meanwhile.
    for (const waiting of this.sites.values()) {
      if (waiting.request?.component === component) {
        this.ask(waiting)
      }
    }
  }

  private settle(site: Site, answer: ModSiteAnswer | null): void {
    const signature = answer === null ? '' : JSON.stringify(answer)
    if (signature === site.answerSignature) {
      return
    }
    site.answer = answer
    site.answerSignature = signature
    for (const listener of site.listeners) {
      listener()
    }
  }
}
