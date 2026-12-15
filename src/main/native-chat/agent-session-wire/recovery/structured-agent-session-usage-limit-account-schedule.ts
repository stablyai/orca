import type { UsageLimitSavedAccountMove } from './structured-agent-session-usage-limit-saved-accounts'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import {
  isNativeChatUsageLimitCutSchedulable,
  type NativeChatUsageLimitCut
} from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { switchFreeIdentity, type SwitchReset } from './structured-agent-session-usage-limit-chain'

type Move = { cut: string; at: number }

export function withMovedCutReset<T extends NativeChatUsageLimitCut>(
  moved: Move | undefined,
  cut: T
): T & SwitchReset {
  return cut.resetsAt === undefined && moved?.cut === switchFreeIdentity(cut)
    ? { ...cut, resetsAt: moved.at, resetFromSwitch: true }
    : cut
}

export function isAccountHoldSchedulable(
  cut: NativeChatUsageLimitCut & SwitchReset,
  now: number,
  verdict: (cut: NativeChatUsageLimitCut & { resetsAt: number } & SwitchReset) => {
    resetsAt: number
  }
): cut is NativeChatUsageLimitCut & { resetsAt: number; turnEndedAt: number } {
  return (
    isNativeChatUsageLimitCutSchedulable(cut, Number.NEGATIVE_INFINITY) &&
    isNativeChatUsageLimitCutSchedulable({ ...cut, ...verdict(cut) }, now)
  )
}

type Auto = StructuredAgentSessionHostDeps['usageLimitAutoContinue']

export function selectionAuthorized(
  auto: Auto,
  record: AutomaticAccountSwitchCut['record'] | null,
  { turnEndedAt: endedAt }: NativeChatUsageLimitCut,
  saved: UsageLimitSavedAccountMove | null,
  moved?: boolean
) {
  const provider = record?.provider
  if (saved?.scheduledReset !== undefined) {
    return !!provider && canScheduleRecovery(auto, provider, endedAt)
  }
  const floor = provider ? auto?.automaticSwitchAdapters?.get(provider)?.after() : undefined
  return (
    moved === true &&
    auto?.isEnabled?.() !== false &&
    (floor === undefined || (Number.isFinite(floor) && (endedAt ?? 0) > floor))
  )
}

function canScheduleRecovery(auto: Auto, provider: AutomaticSwitchProvider, endedAt?: number) {
  const adapter = auto?.automaticSwitchAdapters?.get(provider)
  return (
    !!adapter &&
    auto?.isEnabled() === true &&
    auto.isAutomaticAccountSwitchingOn?.() === true &&
    auto.isAccountSwitchingEnabled?.() !== false &&
    (endedAt ?? 0) > adapter.after()
  )
}

export class RecoveredQuotaResets {
  readonly entries = new Map<string, Move & { valid: () => boolean }>()
  note({ id, record, cut }: AutomaticAccountSwitchCut, at: number | undefined, auto: Auto) {
    this.entries.delete(id)
    if (at === undefined || !record) {
      return
    }
    const { provider } = record
    const witness = auto?.accountWitness?.(provider)
    const endedAt = cut.turnEndedAt
    this.entries.set(id, {
      cut: switchFreeIdentity(cut),
      at: Math.max(endedAt + 1, at),
      valid: () =>
        canScheduleRecovery(auto, provider, endedAt) && auto?.accountWitness?.(provider) === witness
    })
  }
  get(id: string, cut: Pick<NativeChatUsageLimitCut, 'turnItemId' | 'resetsAt'> & SwitchReset) {
    const entry = this.entries.get(id)
    return entry?.cut === switchFreeIdentity(cut) && entry.valid() ? entry : undefined
  }
}
