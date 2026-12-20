import { randomUUID } from 'node:crypto'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { isConsentDesktop } from '../host-management/agent-cli-consent-desktop'
import {
  runApprovedCommand,
  validateProtectedCommand
} from '../../../../credentials/project-secrets/protected-command'
import {
  ProtectedCommandRequest,
  ProtectedCommandAnswer,
  ProtectedCommandReview,
  type PendingProtectedCommand,
  type ProtectedCommandResult
} from '../../../../../shared/rpc-contract/projects/protected-command-params'

type Pending = {
  command: PendingProtectedCommand
  settle: (approval: { temporary?: string } | null) => void
}

const byRuntime = new WeakMap<RpcContext['runtime'], Map<string, Pending>>()

function requirePerson(context: RpcContext): void {
  if (context.caller?.kind !== 'desktop' || !isConsentDesktop(context)) {
    throw new InvalidArgumentError(
      'Review and approve on the execution host in the Orca desktop app.'
    )
  }
}

export const PROTECTED_COMMAND_METHODS = [
  defineMethod({
    name: 'project.requestProtectedCommand',
    permission: 'workspace',
    share: 'not-shared',
    params: ProtectedCommandRequest,
    handler: async (params, context): Promise<ProtectedCommandResult> => {
      const { runtime, signal, callerScope } = context
      if (
        !isAgentRpcCaller(context.caller) ||
        context.plugin ||
        !(
          callerScope?.kind === 'owner' ||
          (callerScope?.kind === 'runtime-paired' && !callerScope.browser)
        )
      ) {
        throw new InvalidArgumentError('Request a protected command from the Orca CLI.')
      }
      validateProtectedCommand(params)
      if (!runtime.isAuthoritativeWindowLive(null)) {
        throw new InvalidArgumentError(
          'Open the Orca desktop app on the execution host before requesting a protected command.'
        )
      }
      const { projectId } = params
      const runtimeId = runtime.getRuntimeId()
      const stillAllowed = () =>
        runtime.isAuthoritativeWindowLive(null) &&
        runtime.getRuntimeId() === runtimeId &&
        runtime
          .listProjects()
          .some(
            (p) =>
              p.id === projectId &&
              (params.source === 'temporary' ||
                p.config?.secretConnectors?.protonPass?.enabled === true)
          )
      if (!stillAllowed() || signal?.aborted) {
        throw new InvalidArgumentError(
          'Check the project and enable Proton Pass before requesting a vault field.'
        )
      }
      const pending = byRuntime.get(runtime) ?? new Map<string, Pending>()
      if (pending.has(projectId)) {
        throw new InvalidArgumentError(
          'Another protected command is awaiting review for this project.'
        )
      }
      byRuntime.set(runtime, pending)
      const command: PendingProtectedCommand = {
        ...params,
        argv: [...params.argv],
        runtimeId,
        requestId: randomUUID(),
        expiresAt: Date.now() + 120_000
      }
      const approval = await new Promise<{ temporary?: string } | null>((resolve) => {
        const cancel = () => settle(null)
        const timer = setTimeout(cancel, 120_000)
        const settle: Pending['settle'] = (answer) => {
          pending.delete(projectId)
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          resolve(answer)
        }
        pending.set(projectId, { command, settle })
        signal?.addEventListener('abort', cancel, { once: true })
      })
      if (!approval || signal?.aborted || Date.now() >= command.expiresAt || !stillAllowed()) {
        throw new InvalidArgumentError('Protected command declined, cancelled or expired.')
      }
      return runApprovedCommand(command, approval.temporary, signal, stillAllowed)
    }
  }),
  defineMethod({
    name: 'project.reviewProtectedCommand',
    permission: 'host-admin',
    share: 'not-shared',
    params: ProtectedCommandReview,
    handler: ({ projectId }, context) => {
      requirePerson(context)
      const entry = byRuntime.get(context.runtime)?.get(projectId)
      if (
        !context.runtime.isAuthoritativeWindowLive(null) ||
        !entry ||
        entry.command.expiresAt <= Date.now()
      ) {
        return { command: null }
      }
      return { command: structuredClone(entry.command) }
    }
  }),
  defineMethod({
    name: 'project.answerProtectedCommand',
    permission: 'host-admin',
    share: 'not-shared',
    params: ProtectedCommandAnswer,
    handler: (answer, context) => {
      requirePerson(context)
      const entry = byRuntime.get(context.runtime)?.get(answer.projectId)
      if (
        !entry ||
        entry.command.requestId !== answer.requestId ||
        answer.runtimeId !== context.runtime.getRuntimeId() ||
        entry.command.runtimeId !== answer.runtimeId ||
        entry.command.expiresAt <= Date.now()
      ) {
        throw new InvalidArgumentError('This command is no longer pending on this host.')
      }
      if (answer.approve && !context.runtime.isAuthoritativeWindowLive(null)) {
        entry.settle(null)
        throw new InvalidArgumentError('The desktop on the execution host is no longer available.')
      }
      if (
        (answer.approve && entry.command.source === 'temporary') !==
        (answer.temporary !== undefined)
      ) {
        throw new InvalidArgumentError('The credential source does not match the request.')
      }
      entry.settle(answer.approve ? { temporary: answer.temporary } : null)
      return { accepted: true }
    }
  })
]
