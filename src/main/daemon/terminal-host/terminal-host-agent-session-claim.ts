import { SessionNotFoundError } from '../protocol/daemon-errors'
import { terminalStartError } from '../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { TerminalCreationWork } from './terminal-creation-work'
import type { ClaimedAgentPtyOwnerRegistry } from '../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import type { PtyCreationDisposition } from '../../../shared/terminal/pty/lifecycle/pty-creation-disposition'
import type { AgentSessionOwnerBinding } from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { SpawnIntent } from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { CreateOrAttachOptions, CreateOrAttachResult } from './terminal-host-create-contract'

export type InternalCreateOrAttachOptions = CreateOrAttachOptions & {
  agentSessionGeneration?: string
  /** Request identity for the fork gate; absent for in-process callers. */
  spawnAdmission?: { clientId: string; declaredIntent: SpawnIntent | null; deadlineAt: number }
  creationWork?: TerminalCreationWork
  onCreationDisposition?: (disposition: PtyCreationDisposition) => void
  onPhysicalOwner?: (completion: Promise<void>, exitCode: () => number | null) => void
  isCanceled?: () => boolean
  cancelSignal?: AbortSignal
}

function observeClaimedSessionExit(
  onExit: InternalCreateOrAttachOptions['streamClient']['onExit']
) {
  let observedExit: { incarnationId: string; cause?: TerminalExitCause } | undefined
  return {
    get exit() {
      return observedExit
    },
    onExit: (code: number, incarnationId: string, cause?: TerminalExitCause): void => {
      observedExit = { incarnationId, cause }
      onExit(code, incarnationId, cause)
    }
  }
}

function isAdoptedOwnerGoneError(error: unknown): boolean {
  return (
    error instanceof SessionNotFoundError ||
    (error instanceof Error && error.name === 'TerminalKilledError')
  )
}

export async function createOrAttachClaimedAgentSession(args: {
  options: InternalCreateOrAttachOptions
  owners: ClaimedAgentPtyOwnerRegistry
  isLive: (owner: AgentSessionOwnerBinding) => boolean
  createOrAttach: (options: InternalCreateOrAttachOptions) => Promise<CreateOrAttachResult>
}): Promise<CreateOrAttachResult> {
  const ensureRequest = args.options.agentSessionEnsure
  if (!ensureRequest) {
    return await args.createOrAttach(args.options)
  }
  for (let attempt = 0; ; attempt += 1) {
    let created: CreateOrAttachResult | null = null
    const observed = observeClaimedSessionExit(args.options.streamClient.onExit)
    const ensured = await args.owners.ensure({
      exitedDuringStart: () =>
        terminalStartError(
          'agent_session_exited_during_start',
          created?.isNew && created.incarnationId === observed.exit?.incarnationId
            ? observed.exit.cause
            : undefined,
          created?.incarnationId
        ),
      creation: args.options.creationWork?.completion,
      onJoin: (creation) => {
        if (creation) {
          args.options.creationWork?.join(creation)
        } else {
          args.options.creationWork?.dispatched()
        }
      },
      claim: ensureRequest.claim,
      surface: ensureRequest.surface,
      spawn: async ({ generation }) => {
        created = await args.createOrAttach({
          ...args.options,
          agentSessionGeneration: generation,
          streamClient: {
            ...args.options.streamClient,
            onExit: observed.onExit
          }
        })
        return { ptyId: args.options.sessionId }
      },
      isLive: args.isLive
    })
    if (ensured.disposition === 'created' && created) {
      return { ...(created as CreateOrAttachResult), agentSessionEnsure: ensured }
    }
    try {
      const adopted = await args.createOrAttach({
        ...args.options,
        sessionId: ensured.owner.ptyId,
        command: undefined,
        agentSessionEnsure: undefined,
        attachOnly: true
      })
      return { ...adopted, agentSessionEnsure: ensured }
    } catch (error) {
      // Owner exited or was killed between ensure() and attach; evict once and retry.
      if (attempt === 0 && isAdoptedOwnerGoneError(error)) {
        args.owners.release(ensured.owner.ptyId, ensured.owner.generation)
        continue
      }
      throw error
    }
  }
}
