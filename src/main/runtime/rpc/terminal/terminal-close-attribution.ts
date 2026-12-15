import { startSpan, withSpan } from '../../../observability/tracer'
import type { TerminalExitCause } from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RpcContext } from '../core'

type TerminalCloseMethod = 'terminal.close' | 'terminal.closeTab'
type TerminalCloseTargetKind = 'terminal' | 'terminal-tab'

export function recordTerminalProcessExitCloseAttribution(details: {
  runtimeId: string
  ptyId: string
  terminal?: string
  tabId?: string
  worktreeId?: string
  exitCode: number
  exitCause: TerminalExitCause
  retiredSurfaces: number
}): void {
  startSpan('terminal.close', {
    kind: 'internal',
    attributes: {
      attribution: 'terminal-close',
      runtimeId: details.runtimeId,
      origin: 'process-exit',
      targetKind: 'terminal',
      ...(details.terminal ? { terminal: details.terminal } : {}),
      ptyId: details.ptyId,
      ...(details.tabId ? { tabId: details.tabId } : {}),
      ...(details.worktreeId ? { worktreeId: details.worktreeId } : {}),
      decision: 'allowed',
      outcome: 'succeeded',
      ptyKilled: false,
      closeReason: 'exited',
      exitCode: details.exitCode,
      exitCause: details.exitCause.kind,
      ...(details.exitCause.kind === 'signaled' ? { exitSignal: details.exitCause.signal } : {}),
      ...(details.exitCause.kind === 'unknown'
        ? { exitCauseReason: details.exitCause.reason }
        : {}),
      retiredSurfaces: details.retiredSurfaces
    }
  }).end()
}

/** Resolves a terminal handle proven to belong to this exiting PTY, omitting it if ownership moved on. */
export function resolveExitedPtyTerminalHandle(args: {
  runtimeId: string
  ptyId: string
  incarnationId: string
  removedSurfaces: readonly { parentTabId: string; leafId: string }[]
  handles: ReadonlyMap<string, { runtimeId: string; ptyId: string | null }>
  handleByPtyId: ReadonlyMap<string, string>
  handleByPtyIncarnation: ReadonlyMap<string, { handle: string; incarnationId: string | null }>
  handleByLeafKey: ReadonlyMap<string, string>
  leaves: ReadonlyMap<string, { ptyId: string | null }>
  findHandleForPtyRecord: (ptyId: string) => string | null
  getLeafKey: (tabId: string, leafId: string) => string
}): string | undefined {
  const belongsToPty = (handle: string | null | undefined): handle is string => {
    if (!handle) {
      return false
    }
    const record = args.handles.get(handle)
    return !record || (record.runtimeId === args.runtimeId && record.ptyId === args.ptyId)
  }
  const directHandle = args.handleByPtyId.get(args.ptyId)
  if (belongsToPty(directHandle)) {
    return directHandle
  }
  const retained = args.handleByPtyIncarnation.get(args.ptyId)
  const retainedHandle =
    retained && (retained.incarnationId === null || retained.incarnationId === args.incarnationId)
      ? retained.handle
      : undefined
  if (belongsToPty(retainedHandle)) {
    return retainedHandle
  }
  const recordHandle = args.findHandleForPtyRecord(args.ptyId)
  if (belongsToPty(recordHandle)) {
    return recordHandle
  }
  if (args.removedSurfaces.length !== 1) {
    return undefined
  }
  const leafKey = args.getLeafKey(
    args.removedSurfaces[0].parentTabId,
    args.removedSurfaces[0].leafId
  )
  const leafHandle =
    args.leaves.get(leafKey)?.ptyId === args.ptyId ? args.handleByLeafKey.get(leafKey) : undefined
  return belongsToPty(leafHandle) ? leafHandle : undefined
}

export function withTerminalCloseAttribution(
  method: TerminalCloseMethod,
  context: Pick<
    RpcContext,
    'runtime' | 'clientKind' | 'pairedDeviceId' | 'connectionId' | 'requestId'
  >,
  targetKind: TerminalCloseTargetKind,
  terminal: string,
  close: () => Promise<RuntimeTerminalClose>
): Promise<RuntimeTerminalClose> {
  return withSpan(
    method,
    async (span) => {
      span.setAttribute('decision', 'allowed')
      try {
        const result = await close()
        span.setAttribute('outcome', 'succeeded')
        span.setAttribute('tabId', result.tabId)
        span.setAttribute('ptyKilled', result.ptyKilled)
        if (result.closeMode) {
          span.setAttribute('closeMode', result.closeMode)
        }
        return result
      } catch (error) {
        span.setAttribute('outcome', 'failed')
        throw error
      }
    },
    {
      kind: 'client',
      attributes: {
        attribution: 'terminal-close',
        runtimeId: context.runtime.getRuntimeId(),
        origin: context.clientKind ?? 'in-process',
        deviceId: context.pairedDeviceId ?? 'in-process',
        connectionGeneration: context.connectionId ?? 'in-process',
        requestId: context.requestId ?? 'in-process',
        targetKind,
        terminal,
        closeReason: 'closed'
      }
    }
  )
}
