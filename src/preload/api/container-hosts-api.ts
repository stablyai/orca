import type { ContainerHostCreateResult } from '#shared/container-host/container-host-types'

export type ContainerHostsApi = {
  /** Whether this Mac can run containers. */
  available: () => Promise<boolean>
  /** Starts a container for the project's local repos. The first time takes minutes: it builds the image. */
  create: (args: { projectId: string }) => Promise<ContainerHostCreateResult>
}
