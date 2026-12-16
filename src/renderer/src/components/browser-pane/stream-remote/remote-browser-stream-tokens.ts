export type RemoteBrowserViewportSize = {
  width: number
  height: number
  /** A viewport preset's device; without one the host fits the page to the pane at this display's scale. */
  device?: { deviceScaleFactor: number; mobile: boolean }
}

// Ignore sub-pixel resize jitter so layout settling cannot tear down healthy streams.
export function areRemoteViewportSizesNear(
  a: RemoteBrowserViewportSize | null,
  b: RemoteBrowserViewportSize | null
): boolean {
  if (!a || !b) {
    return false
  }
  return (
    Math.abs(a.width - b.width) <= 3 &&
    Math.abs(a.height - b.height) <= 3 &&
    a.device?.deviceScaleFactor === b.device?.deviceScaleFactor &&
    a.device?.mobile === b.device?.mobile
  )
}

export type RemoteBrowserStreamToken = {
  tabId: string
  environmentId: string
  remotePageId: string
  generation: number
  operationGeneration: number
}

export type RemoteBrowserStreamSubscription = {
  token: RemoteBrowserStreamToken
  unsubscribe: () => void
  /** Sends an in-place viewport update over the stream's binary channel; null falls back immediately, false falls back async. */
  updateViewport?: (
    viewportSize: RemoteBrowserViewportSize,
    deviceScaleFactor: number,
    requestId?: number
  ) => Promise<boolean> | null
}

export type RemoteBrowserOperationToken = {
  tabId: string
  environmentId: string
  remotePageId: string | null
  generation: number
}

export type RemoteBrowserPaneIdentity = {
  isMounted(): boolean
  isActive(): boolean
  getTabId(): string
  getEnvironmentId(): string | null
  browserPageExists(tabId: string): boolean
}

// Separate pane/page operation epochs from individual stream subscriptions so each can supersede in-flight work independently.
export class RemoteBrowserOperationTokens {
  private operationGeneration = 0
  private streamGeneration = 0
  private activeStreamToken: RemoteBrowserStreamToken | null = null
  private remotePageId: string | null = null

  constructor(private readonly identity: RemoteBrowserPaneIdentity) {}

  get remotePage(): string | null {
    return this.remotePageId
  }

  setRemotePage(remotePageId: string | null): void {
    this.remotePageId = remotePageId
  }

  createOperationToken(remotePageId: string | null = null): RemoteBrowserOperationToken | null {
    const environmentId = this.identity.getEnvironmentId()
    if (!environmentId) {
      return null
    }
    return {
      tabId: this.identity.getTabId(),
      environmentId,
      remotePageId,
      generation: this.operationGeneration
    }
  }

  isCurrent(token: RemoteBrowserOperationToken): boolean {
    return (
      this.identity.isMounted() &&
      this.identity.isActive() &&
      this.identity.browserPageExists(token.tabId) &&
      this.identity.getTabId() === token.tabId &&
      this.identity.getEnvironmentId() === token.environmentId &&
      this.operationGeneration === token.generation &&
      (token.remotePageId === null || this.remotePageId === token.remotePageId)
    )
  }

  isCurrentStreamOperation(token: RemoteBrowserStreamToken): boolean {
    return this.isCurrent(toOperationToken(token))
  }

  isCurrentStreamToken(token: RemoteBrowserStreamToken): boolean {
    const active = this.activeStreamToken
    return (
      active?.generation === token.generation &&
      active.operationGeneration === token.operationGeneration &&
      active.tabId === token.tabId &&
      active.environmentId === token.environmentId &&
      active.remotePageId === token.remotePageId &&
      this.isCurrentStreamOperation(token)
    )
  }

  // Timers cannot recall dispatched awaits; bump the operation generation so they reject their own stale token on resume.
  supersedeOperations(): void {
    this.operationGeneration += 1
  }

  supersedeStream(): void {
    this.streamGeneration += 1
  }

  claimStreamToken(
    operationToken: RemoteBrowserOperationToken,
    remotePageId: string
  ): RemoteBrowserStreamToken {
    const token: RemoteBrowserStreamToken = {
      tabId: this.identity.getTabId(),
      environmentId: operationToken.environmentId,
      remotePageId,
      generation: this.streamGeneration + 1,
      operationGeneration: operationToken.generation
    }
    this.streamGeneration = token.generation
    this.activeStreamToken = token
    return token
  }

  releaseStreamToken(): void {
    this.activeStreamToken = null
  }

  retireAll(): void {
    this.supersedeOperations()
    this.supersedeStream()
    this.releaseStreamToken()
  }
}

export function toOperationToken(token: RemoteBrowserStreamToken): RemoteBrowserOperationToken {
  return {
    tabId: token.tabId,
    environmentId: token.environmentId,
    remotePageId: token.remotePageId,
    generation: token.operationGeneration
  }
}
