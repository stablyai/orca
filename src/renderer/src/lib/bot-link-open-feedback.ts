import { toast } from 'sonner'
import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import type { BotLinkResolution } from '../../../shared/bots/links/bot-link-resolution'
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../shared/errors/error-message'

export type BotDeepLinkOutcomeLog = 'opened' | 'routed' | 'missing' | 'cancelled' | 'failed'

export function logBotDeepLinkReceived(detail: CrashReportBreadcrumbData): void {
  recordRendererCrashBreadcrumb('bot_deep_link_received', detail)
}

export function logBotDeepLinkOutcome(
  kind: string,
  outcome: BotDeepLinkOutcomeLog | null,
  detail?: CrashReportBreadcrumbData,
  error?: unknown
): void {
  if (!outcome) {
    return
  }
  recordRendererCrashBreadcrumb('bot_deep_link_outcome', {
    kind,
    outcome,
    ...detail,
    ...(error !== undefined ? { error: errorMessage(error) } : {})
  })
}

export function sayThreadMissing(): void {
  toast.info(translate('bots.deepLink.missing', "That conversation isn't open on this computer."))
}

function hostNames(hostIds: readonly ExecutionHostId[]): string {
  const state = useAppStore.getState()
  return hostIds.map((hostId) => selectExecutionHostDisplayLabel(state, hostId)).join(', ')
}

export function sayUnreachable(hostIds: readonly ExecutionHostId[]): void {
  toast.info(
    translate(
      'bots.deepLink.unreachable',
      "Couldn't reach {{hosts}}. The bot may be there; open the link again once it's back.",
      { hosts: hostNames(hostIds) }
    )
  )
}

/** Why a link whose bot was found on no one computer opens nothing. */
export function sayNotOpened(
  resolution: Exclude<BotLinkResolution<Bot, ExecutionHostId>, { kind: 'open' | 'missing' }>
): void {
  switch (resolution.kind) {
    case 'pick':
      // Ids are random per computer, so two that match can't be told apart from the link.
      toast.info(
        translate(
          'bots.deepLink.pick',
          'More than one computer has a bot for this link: {{hosts}}. Open it from the sidebar.',
          { hosts: hostNames(resolution.matches.map((match) => match.hostId)) }
        )
      )
      return
    case 'unreachable':
      sayUnreachable(resolution.hostIds)
      return
    case 'update-needed':
      toast.info(
        translate('bots.deepLink.updateNeeded', 'Update Orca on {{hosts}} to open this bot here.', {
          hosts: hostNames(resolution.hostIds)
        })
      )
  }
}

/** Why a link pinned to one item on one computer opened nothing. */
export type PinnedBotItemProblem =
  | { kind: 'unpaired' }
  /** A teammate's computer answered: what it shares doesn't reach that item. */
  | { kind: 'not-shared' }
  | {
      kind: 'away' | 'update-needed' | 'refused' | 'missing' | 'agent-missing'
      hostId: ExecutionHostId
    }

export function sayPinnedBotItemNotOpened(problem: PinnedBotItemProblem): void {
  if (problem.kind === 'unpaired') {
    toast.info(
      translate(
        'bots.deepLink.itemUnpaired',
        "That link is for a computer this Orca isn't paired with."
      )
    )
    return
  }
  if (problem.kind === 'not-shared') {
    toast.info(
      translate(
        'bots.deepLink.itemNotOwner',
        "This work is tracked in its owner's Orca. Only the agent's owner can open it."
      )
    )
    return
  }
  const { kind, hostId } = problem
  const host = hostNames([hostId])
  switch (kind) {
    case 'away':
      sayUnreachable([hostId])
      return
    case 'update-needed':
      sayNotOpened({ kind, hostIds: [hostId] })
      return
    case 'refused':
      toast.info(
        translate(
          'bots.deepLink.itemRefused',
          "{{host}} doesn't give this Orca access to that item.",
          { host }
        )
      )
      return
    case 'missing':
      toast.info(translate('bots.deepLink.itemMissingOn', "That item isn't on {{host}}.", { host }))
      return
    case 'agent-missing':
      toast.info(
        translate(
          'bots.deepLink.itemAgentMissing',
          "That item is on {{host}}, but its agent isn't listed there.",
          { host }
        )
      )
  }
}

/** How an item link's open ended: `unreachable` when its computer didn't answer, as opposed to
 *  answering that it has no such item; `cancelled` when a newer navigation took over meanwhile. */
export type BotItemNumberOpen = 'opened' | 'missing' | 'unreachable' | 'cancelled'

/** Why an item link opened nothing, when it didn't. */
export function sayBotItemNotOpened(outcome: BotItemNumberOpen, hostId: ExecutionHostId): void {
  if (outcome === 'missing') {
    toast.info(translate('bots.deepLink.itemMissing', "That item isn't on this computer."))
  } else if (outcome === 'unreachable') {
    sayUnreachable([hostId])
  }
}
