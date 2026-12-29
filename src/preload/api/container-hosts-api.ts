import type {
  ContainerHostCreateResult,
  ContainerHostSupport
} from '#shared/container-host/container-host-types'

export type ContainerHostsApi = {
  /** Whether this computer can run containers. */
  support: () => Promise<ContainerHostSupport>
  /** Starts a container for the project's local repos. The first time takes minutes: it builds the image. */
  create: (args: { projectId: string }) => Promise<ContainerHostCreateResult>
}
