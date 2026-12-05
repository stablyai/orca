export class OrcaCloudRequestError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly errorCode?: string
  ) {
    super(`orca_cloud_request_failed_${statusCode}`)
    this.name = 'OrcaCloudRequestError'
  }
}
