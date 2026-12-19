import type {
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult,
  AgentSessionModSite,
  AgentSessionModSiteComponent
} from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'

type SiteProps = Record<string, unknown>

/** A mod's drawing for one site: the agent's unchecked tree, and Orca's props as mods rewrote them. */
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

  constructor(
    readonly act: (operation: AgentSessionModPaneOperation) => Promise<AgentSessionModPaneResult>
  ) {}

  /** A process that ends takes its mods' drawings with it. */
  setLive(live: boolean): void {
    if (live === this.live) {
      return
    }
    this.live = live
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
    if (!this.drawn.has(component)) {
      if (this.probing.has(component)) {
        return
      }
      this.probing.add(component)
    }
    void this.send(site, request)
  }

  private async sendThemePart(site: Site, request: ModSiteRequest): Promise<void> {
    site.stale = false
    site.asking = true
    const result = await this.act({ action: 'render-site', ...request })
    site.asking = false
    if (result.status === 'ok' && this.live) {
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
    const { epoch } = this
    site.stale = false
    site.asking = true
    const result = await this.act({ action: 'render-site', ...request })
    site.asking = false
    if (result.status === 'ok' && result.hooked === true) {
      this.drawn.add(component)
      if (this.live) {
        this.settle(site, {
          tree: result.tree,
          props: result.props ?? request.props,
          clientModules: result.clientModules ?? {}
        })
      }
    } else if (result.status === 'ok' || !this.drawn.has(component)) {
      // A failed first ask counts as undrawn until the mods change, so it is not asked per row.
      this.drawn.delete(component)
      if (epoch === this.epoch) {
        this.undrawn.add(component)
      } else {
        site.stale = true
      }
      this.settle(site, null)
    }
    if (epoch === this.epoch) {
      this.probing.delete(component)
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
