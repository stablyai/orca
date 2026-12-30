import type { SSH_APPLICATION_REQUESTS } from '#shared/backend/backend-ssh-ipc-channels'

export type SshApplicationRequest = (typeof SSH_APPLICATION_REQUESTS)[number]

// oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: Renderer arguments arrive untyped; each operation declares and validates the shape it accepts.
export type SshOperation = (args: any) => unknown

export type RegisterSshRequest = (channel: SshApplicationRequest, operation: SshOperation) => void
