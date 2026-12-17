export class TopoCloudRequestError extends Error {
  // Preserve the server error discriminator so callers can distinguish business 4xx outcomes.
  constructor(
    public readonly statusCode: number,
    public readonly errorCode?: string,
    public readonly retryAfterMs: number | null = null
  ) {
    super(`topo_cloud_request_failed_${statusCode}`)
    this.name = 'TopoCloudRequestError'
  }
}

// Without an explicit rejection, a rotating credential may already be spent.
export function isAmbiguousCloudRequestFailure(error: unknown): boolean {
  return !(error instanceof TopoCloudRequestError)
}
