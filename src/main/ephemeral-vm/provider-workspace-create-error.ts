export class ProviderWorkspaceCreateError extends Error {
  readonly code = 'host_create_failed'

  constructor(
    message: string,
    readonly data: Record<string, unknown>
  ) {
    super(message)
  }
}
