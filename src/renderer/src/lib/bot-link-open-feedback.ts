import { toast } from 'sonner'
import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { translate } from '@/i18n/i18n'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import type { BotLinkResolution } from '../../../shared/bots/links/bot-link-resolution'
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import {
  isRuntimeHostContactRevokedVerdict,
  runtimeHostContactForEntry
} from '#shared/remote-runtime/host-status/runtime-host-contact'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { botHostTarget } from '@/lib/bot-hosts'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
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

function sayBotItemRefused(hostId: ExecutionHostId): void {
  toast.info(
    translate(
      'bots.deepLink.itemRefused',
      "{{host}} doesn't give this Orca access to that item. Pair them again in Settings > Remote Orca Servers.",
      { host: hostNames([hostId]) }
    )
  )
}

/** Why a link that names its computer opened nothing: that computer didn't answer or refuses this Orca. */
export function sayBotItemHostAway(hostId: ExecutionHostId, number: number): void {
  const environmentId = runtimeTargetEnvironmentId(botHostTarget(hostId))
  const entry = environmentId
    ? useAppStore.getState().runtimeStatusByEnvironmentId.get(environmentId)
    : undefined
  if (entry && isRuntimeHostContactRevokedVerdict(runtimeHostContactForEntry(entry))) {
    sayBotItemRefused(hostId)
    return
  }
  toast.info(
    translate(
      'bots.deepLink.itemUnreachable',
      "Couldn't reach {{host}}, which has item {{number}}. Open Orca there, then open the link again.",
      { host: hostNames([hostId]), number }
    )
  )
}

export function sayBotItemHostUnpaired(number: number): void {
  toast.info(
    translate(
      'bots.deepLink.itemUnpaired',
      "Item {{number}} is on a computer this Orca isn't paired with. Pair it in Settings > Remote Orca Servers, then open the link again.",
      { number }
    )
  )
}

/** How an item link's open ended: `unreachable` when its computer didn't answer, as opposed to
 *  answering that it has no such item; `refused` when it won't show it to this Orca; `cancelled` when a newer navigation took over meanwhile. */
export type BotItemNumberOpen = 'opened' | 'missing' | 'refused' | 'unreachable' | 'cancelled'

/** Why an item link opened nothing, when it didn't. */
export function sayBotItemNotOpened(outcome: BotItemNumberOpen, hostId: ExecutionHostId): void {
  if (outcome === 'missing') {
    toast.info(
      hostId === LOCAL_EXECUTION_HOST_ID
        ? translate('bots.deepLink.itemMissing', "That item isn't on this computer.")
        : translate('bots.deepLink.itemMissingOn', "That item isn't on {{host}}.", {
            host: hostNames([hostId])
          })
    )
  } else if (outcome === 'refused') {
    sayBotItemRefused(hostId)
  } else if (outcome === 'unreachable') {
    sayUnreachable([hostId])
  }
}
