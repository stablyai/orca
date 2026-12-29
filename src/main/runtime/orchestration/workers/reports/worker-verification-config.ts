import { z } from 'zod'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'

const VerificationCommands = lazyZodSchema(() =>
  z.record(z.string(), z.record(z.string(), z.string().trim().min(1)))
)

export function configuredVerificationCommand(
  configJson: string,
  project: WorkspaceHookOwner,
  host: ExecutionHostId,
  name: string,
  registeredProjects: () => readonly WorkspaceHookOwner[]
): string | undefined {
  const config = VerificationCommands.safeParse(JSON.parse(configJson))
  if (!config.success) {
    return undefined
  }
  const qualified = `${host}|${project.path}`
  let commands = config.data[qualified]
  if (!Object.hasOwn(config.data, qualified) && Object.hasOwn(config.data, project.path)) {
    const hasOtherProjectAtPath = registeredProjects().some(
      (other) =>
        other.path === project.path &&
        (other.id !== project.id ||
          canonicalExecutionHostId(getRepoExecutionHostId(other)) !== host)
    )
    if (!hasOtherProjectAtPath) {
      commands = config.data[project.path]
    }
  }
  return commands && Object.hasOwn(commands, name) ? commands[name] : undefined
}
