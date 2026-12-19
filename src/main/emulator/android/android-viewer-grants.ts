import { randomUUID } from 'node:crypto'

export type AndroidViewerAccess = {
  peer: string
  key: string
  allowed(): boolean
  observe(changed: () => void): () => void
}

type Grant = {
  access: AndroidViewerAccess
  path: string
  close: Set<() => void>
  videos: number
  timer?: NodeJS.Timeout
  unsubscribe: () => void
}

/** One listener and encoder per device, with independently revocable video and input paths. */
export class AndroidViewerGrants {
  private readonly viewing = new Map<string, AbortController>()
  private readonly grants = new Map<string, Grant>()

  issue(access: AndroidViewerAccess): string {
    if (!access.allowed()) {
      throw new Error('This workspace no longer has access to the Android device.')
    }
    for (const grant of this.grants.values()) {
      if (grant.access.key === access.key && grant.access.peer === access.peer) {
        this.expireIdle(grant)
        return grant.path
      }
    }
    if (this.grants.size >= 16) {
      throw new Error('Close an unused Android viewer and try again.')
    }
    const path = `/${randomUUID()}`
    const grant: Grant = {
      path,
      access,
      close: new Set(),
      videos: 0,
      unsubscribe: access.observe(() => {
        if (!access.allowed()) {
          this.revoke(grant)
        }
      })
    }
    this.grants.set(path, grant)
    this.expireIdle(grant)
    return path
  }

  watch(path: string, video: boolean, close: () => void): (() => void) | undefined {
    const grant = this.grants.get(path)
    if (!grant || !grant.access.allowed()) {
      return undefined
    }
    clearTimeout(grant.timer)
    grant.close.add(close)
    if (video) {
      if (!this.viewing.has(grant.access.peer)) {
        this.viewing.set(grant.access.peer, new AbortController())
      }
      grant.videos++
    }
    return () => {
      if (grant.close.delete(close)) {
        if (video) {
          grant.videos--
          this.endViewingIfIdle(grant.access.peer)
        }
        this.expireIdle(grant)
      }
    }
  }

  active(peer: string): AbortSignal | undefined {
    for (const grant of this.grants.values()) {
      if (grant.access.peer === peer && grant.videos > 0 && grant.access.allowed()) {
        return this.viewing.get(peer)?.signal
      }
    }
    return undefined
  }

  private endViewingIfIdle(peer: string) {
    if (!this.active(peer)) {
      const controller = this.viewing.get(peer)
      this.viewing.delete(peer)
      controller?.abort()
    }
  }

  private expireIdle(grant: Grant) {
    if (grant.close.size === 0) {
      clearTimeout(grant.timer)
      grant.timer = setTimeout(() => this.revoke(grant), 60_000).unref()
    }
  }

  private revoke(grant: Grant) {
    this.grants.delete(grant.path)
    clearTimeout(grant.timer)
    grant.unsubscribe()
    this.endViewingIfIdle(grant.access.peer)
    for (const close of grant.close) {
      close()
    }
    grant.close.clear()
  }

  close() {
    for (const grant of this.grants.values()) {
      this.revoke(grant)
    }
  }
}
