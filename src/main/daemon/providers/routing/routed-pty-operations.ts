import type {
  IPtyProvider,
  PtyProviderBufferSnapshotOptions
} from '../../../providers/pty/provider-contract'
import { terminateResolvedDaemonSession } from '../../server/daemon-fenced-termination'
import type { PtyFencedTerminationRequest } from '../../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import type { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'

export abstract class RoutedPtyOperations<T extends IPtyProvider> {
  protected abstract providerFor(id: string): T
  protected abstract readonly resolver: DaemonSessionOwnerResolver<T>
  protected abstract shutdownOwner(
    id: string,
    opts: Parameters<IPtyProvider['shutdown']>[1],
    owner: T
  ): Promise<void>

  // Unknown routes cannot make omitted owners authoritative.
  providesAgentSessionOwnerListings = (id: string): boolean =>
    this.resolver.getVerifiedRoute(id)?.providesAgentSessionOwnerListings?.(id) === true

  getPtyAvailability = (id: string): boolean | null =>
    this.providerFor(id).getPtyAvailability?.(id) ?? null

  getPtyRoute(id: string) {
    const owner = this.resolver.getInputRoute(id)
    const route = owner?.getPtyRoute?.(id)
    if (route === undefined && owner?.hasPty?.(id)) {
      return undefined
    }
    return route && route.incarnationId === this.resolver.getRouteIncarnation(id) ? route : null
  }

  matchesPtyRoute = (id: string, incarnationId: string): boolean =>
    this.getPtyRoute(id)?.incarnationId === incarnationId

  supportsGracefulFencedShutdown = (id: string, incarnation?: string) =>
    this.resolver.supportsGracefulFencedShutdown(id, incarnation)

  supportsFencedTermination = (id: string, requireIdle?: true): boolean =>
    this.resolver.getVerifiedRoute(id)?.supportsFencedTermination?.(id, requireIdle) === true

  killFenced = (request: PtyFencedTerminationRequest) =>
    terminateResolvedDaemonSession(request, () =>
      this.resolver.resolveTermination(request.id, request.expectedIncarnationId)
    )

  shutdown = async (id: string, opts: Parameters<IPtyProvider['shutdown']>[1]): Promise<void> => {
    if (!opts.expectedIncarnationId) {
      return this.shutdownOwner(id, opts, this.providerFor(id))
    }
    const owner = await this.resolver.resolveTermination(
      id,
      opts.expectedIncarnationId,
      opts.deadlineMs
    )
    if (
      (opts.deadlineMs !== undefined && Date.now() >= opts.deadlineMs) ||
      owner.kind !== 'owner' ||
      (!opts.immediate &&
        !opts.allowAttachedGracefulShutdown &&
        owner.provider.supportsGracefulFencedShutdown &&
        !owner.provider.supportsGracefulFencedShutdown(id, opts.expectedIncarnationId)) ||
      this.resolver.getVerifiedRoute(id) !== owner.provider ||
      this.resolver.getRouteIncarnation(id) !== opts.expectedIncarnationId
    ) {
      throw new TerminalSessionOwnerUnverifiedError(id)
    }
    opts.validateOwner?.()
    return this.shutdownOwner(id, opts, owner.provider)
  }

  resize: IPtyProvider['resize'] = (id, cols, rows, cell) =>
    this.providerFor(id).resize(id, cols, rows, cell)
  pauseProducer = (id: string): void => this.providerFor(id).pauseProducer?.(id)
  resumeProducer = (id: string): void => this.providerFor(id).resumeProducer?.(id)
  setPtyBackgrounded = (id: string, background: boolean): void =>
    this.providerFor(id).setPtyBackgrounded?.(id, background)
  sendSignal: IPtyProvider['sendSignal'] = (id, signal, target) =>
    this.providerFor(id).sendSignal(id, signal, target)
  getCwd = (id: string): Promise<string> => this.providerFor(id).getCwd(id)
  getInitialCwd = (id: string): Promise<string> => this.providerFor(id).getInitialCwd(id)
  getAppliedSize = async (id: string): Promise<{ cols: number; rows: number } | null> =>
    (await this.providerFor(id).getAppliedSize?.(id)) ?? null
  getBufferSnapshot = async (id: string, opts?: PtyProviderBufferSnapshotOptions) =>
    (await this.providerFor(id).getBufferSnapshot?.(id, opts)) ?? null
  supportsVisibleProjectionSnapshot = (id: string): boolean =>
    this.providerFor(id).supportsVisibleProjectionSnapshot?.(id) === true
  clearBuffer: IPtyProvider['clearBuffer'] = (id, target) =>
    this.providerFor(id).clearBuffer(id, target)
  resetInputModes: IPtyProvider['resetInputModes'] = (id, target) =>
    this.providerFor(id).resetInputModes(id, target)
  reportFocusLost = async (id: string): Promise<void> => this.providerFor(id).reportFocusLost?.(id)
  requestRepaint = async (id: string): Promise<void> => this.providerFor(id).requestRepaint?.(id)
  closeStartupQueryAuthority = async (id: string): Promise<number> =>
    (await this.providerFor(id).closeStartupQueryAuthority?.(id)) ?? 0
  acknowledgeDataEvent = (id: string, charCount: number): void =>
    this.providerFor(id).acknowledgeDataEvent(id, charCount)
  hasChildProcesses = (id: string): Promise<boolean> => this.providerFor(id).hasChildProcesses(id)

  async getForegroundProcess(id: string): Promise<string | null> {
    return this.providerFor(id).getForegroundProcess(id)
  }
  async confirmForegroundProcess(id: string): Promise<string | null> {
    return this.providerFor(id).confirmForegroundProcess?.(id) ?? null
  }
  async confirmShellForeground(id: string): Promise<boolean> {
    return (await this.providerFor(id).confirmShellForeground?.(id)) ?? false
  }
  hasProvenWslPty(id: string, expectedIncarnationId?: string): boolean {
    return this.resolver.hasProvenWslPty(id, expectedIncarnationId)
  }
}
