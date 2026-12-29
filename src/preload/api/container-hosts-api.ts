import type {
  ContainerHostCreateResult,
  ContainerHostSupport
} from '#shared/container-host/container-host-types'

export type ContainerHostsApi = {
  /** Whether this computer can run containers. */
  support: () => Promise<ContainerHostSupport>
  /** Starts a container for one workspace of a local repo. The first time takes minutes: it builds the image. */
  create: (args: { repoId: string; workspaceName: string }) => Promise<ContainerHostCreateResult>
}
