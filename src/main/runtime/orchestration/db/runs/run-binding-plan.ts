import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { LegacyCompatibilityPrincipalRow, RunRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { isEquivalentPaneKey } from '../pane-key-match'
import {
  mailboxAddressOf,
  runCoordinatorKey,
  type OrchestrationCoordinatorKey
} from '../../addressing/orchestration-caller-identity'

/** What a returning legacy coordinator claims to hold. */
export type LegacyCoordinatorAuthority = {
  runId: string
  principalId: string | null
  terminalHandle: string
  paneKey: string
  consumerGeneration: number
}

export type RunBindingFacts = {
  run: RunRow
  coordinator: OrchestrationCoordinatorKey
  /** The Run already names this coordinator. */
  sameBinding: boolean
  takeoverLegacy: boolean
  /** The Run was adopted from the older, Run-less orchestration. */
  adopted: boolean
  /** The caller proved it is the legacy coordinator the adopted Run kept. */
  provenLegacyCoordinator: boolean
  hasActiveLegacyWork: boolean
  legacyPrincipal: LegacyCompatibilityPrincipalRow | undefined
  legacyCoordinatorHandle: string | null
}

export type RunBindingUpdate =
  | { kind: 'none' }
  /** Same consumer: only fills in the session id an older writer omitted. */
  | { kind: 'record-session' }
  /** A new consumer generation, fenced from the deliveries of the one before. */
  | {
      kind: 'rebind'
      revokedPrincipalId: string | null
      repointsUnreadMail: boolean
      /** Mail still filed under the legacy coordinator, when this binding replaces it. */
      legacyMailTakeover: { from: string | null } | null
    }

export type RunBindingPlan = {
  /** The old and new coordinators' addresses; unread mail sent there belongs to the Run. */
  coordinatorAddresses: ReadonlySet<string>
  /** Chats that gain or lose this Run. */
  affectedSessions: readonly OrcaSessionId[]
  update: RunBindingUpdate
  /** The Run gains a coordinator to tell about it. */
  bindsCoordinator: boolean
}

export function provesLegacyCoordinator(
  run: RunRow,
  coordinator: OrchestrationCoordinatorKey,
  authority: LegacyCoordinatorAuthority,
  principal: LegacyCompatibilityPrincipalRow | undefined
): boolean {
  return (
    authority.principalId !== null &&
    authority.runId === run.id &&
    authority.consumerGeneration === run.consumer_generation &&
    principal?.run_id === run.id &&
    principal.role === 'coordinator' &&
    principal.status === 'committed' &&
    principal.terminal_handle === authority.terminalHandle &&
    isEquivalentPaneKey(principal.pane_key, authority.paneKey) &&
    coordinator.terminalHandle === authority.terminalHandle &&
    coordinator.paneKey !== null &&
    isEquivalentPaneKey(coordinator.paneKey, authority.paneKey)
  )
}

/** Only live legacy work requires takeover attestation; settled work has no competing authority. */
export function legacyTakeoverRefusal(
  facts: RunBindingFacts,
  callerIsWorker: () => boolean
): OrchestrationError | null {
  if (facts.takeoverLegacy) {
    return facts.adopted
      ? null
      : new OrchestrationError(
          'invalid_argument',
          'Legacy takeover is only available for the automatically adopted Run.'
        )
  }
  if (!facts.hasActiveLegacyWork || facts.sameBinding || facts.provenLegacyCoordinator) {
    return null
  }
  if (callerIsWorker()) {
    return new OrchestrationError(
      'consumer_fenced',
      `Run ${facts.run.id} still has active legacy work and this caller cannot bind it. Nothing changed.`,
      { effectsApplied: false }
    )
  }
  return new OrchestrationError(
    'consumer_fenced',
    'This adopted Run still has live legacy work. Its attested coordinator may rebind it, or a current coordinator may explicitly use run-use --takeover-legacy.',
    {
      effectsApplied: false,
      recoveryCommand: `orca orchestration run-use --id ${facts.run.id} --takeover-legacy`
    }
  )
}

export function planRunBinding(facts: RunBindingFacts): RunBindingPlan {
  const { run, coordinator } = facts
  const previous = runCoordinatorKey(run)
  const sessionMoved = previous.orcaSessionId !== coordinator.orcaSessionId
  const update = planBindingUpdate(facts, previous, sessionMoved)
  return {
    coordinatorAddresses: new Set(
      [mailboxAddressOf(previous), mailboxAddressOf(coordinator)].filter(
        (address) => address !== null
      )
    ),
    affectedSessions: sessionMoved
      ? [previous.orcaSessionId, coordinator.orcaSessionId].filter((session) => session !== null)
      : [],
    update,
    bindsCoordinator:
      update.kind === 'rebind'
        ? Object.values(coordinator).some((key) => key !== null)
        : update.kind === 'record-session' && coordinator.orcaSessionId !== null
  }
}

function planBindingUpdate(
  facts: RunBindingFacts,
  previous: OrchestrationCoordinatorKey,
  sessionMoved: boolean
): RunBindingUpdate {
  const { run, coordinator, sameBinding, takeoverLegacy } = facts
  const sameHandle = run.coordinator_handle === coordinator.terminalHandle
  const takeoverPending =
    takeoverLegacy && !(sameBinding && sameHandle && facts.legacyPrincipal?.status !== 'committed')
  if (!takeoverPending && sameBinding && sameHandle) {
    return { kind: sessionMoved ? 'record-session' : 'none' }
  }
  return {
    kind: 'rebind',
    revokedPrincipalId: supersededLegacyPrincipal(facts)?.id ?? null,
    repointsUnreadMail: sessionMoved || previous.terminalHandle !== coordinator.terminalHandle,
    legacyMailTakeover:
      takeoverLegacy || replacesLegacyCoordinator(facts)
        ? { from: facts.legacyCoordinatorHandle }
        : null
  }
}

function supersededLegacyPrincipal(
  facts: RunBindingFacts
): LegacyCompatibilityPrincipalRow | undefined {
  const { coordinator, takeoverLegacy, legacyPrincipal: principal } = facts
  if (!facts.adopted || principal?.status !== 'committed') {
    return undefined
  }
  if (takeoverLegacy) {
    return principal
  }
  const stillCoordinates =
    principal.terminal_handle === coordinator.terminalHandle &&
    coordinator.paneKey !== null &&
    isEquivalentPaneKey(principal.pane_key, coordinator.paneKey)
  return facts.hasActiveLegacyWork || stillCoordinates ? undefined : principal
}

function replacesLegacyCoordinator(facts: RunBindingFacts): boolean {
  return Boolean(
    facts.adopted &&
    !facts.provenLegacyCoordinator &&
    facts.legacyCoordinatorHandle &&
    (facts.legacyCoordinatorHandle !== facts.coordinator.terminalHandle || !facts.sameBinding)
  )
}
