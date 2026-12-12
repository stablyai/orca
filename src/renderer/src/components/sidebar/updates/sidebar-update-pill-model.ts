import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { agentCliProductName } from '@/components/agent-cli-update/agent-cli-product-name'
import * as cliCard from '@/components/agent-cli-update/agent-cli-update-card-offer'
import type * as cliList from '@/components/status-bar/updates/AgentCliUpdateList'
import type { AppState } from '@/store/types'
import * as cliDef from '../../../../../shared/agent-launch/installation/agent-cli-update'
import * as cliRuns from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'

type Agent = cliDef.AgentCliUpdateAgent
type Row = cliList.AgentCliUpdateRow
export type PillSession = Readonly<{
  targets: readonly { hostKey: string; agent: Agent }[]
  exiting: boolean
}>
export type PillState = Pick<
  AppState,
  'updateStatus' | 'dismissedUpdateVersion' | 'updateUserInitiatedCycle' | 'agentCliUpdates'
>
type PillMem = { memory: cliCard.AgentCliUpdateCardMemory; seen: ReadonlySet<string> }
type PillOpts = { isWeb?: boolean; mem?: PillMem; now?: number; t?: Translate; rev?: number }

const DAY = cliCard.AGENT_CLI_UPDATE_CARD_INTERVAL_MS
const { agentCliUpdateBusy: isBusy, agentCliUpdateStartable: isStartable } = cliRuns
const { agentCliUpdateOfferKey: offerKey, agentCliUpdateCardWait: cardWait } = cliCard
export const cliFailureKey = (hk: string, a: Agent, at: number) => `${hk}\n${a}\nfailed\n${at}`

let cachedMem: PillMem | null = null
let cachedRev = -1
export const resetPillMemoryCache = () => {
  cachedMem = null
  cachedRev = -1
}
export function readPillMemory(): PillMem {
  const rev = cliCard.agentCliUpdateCardMemoryRev()
  if (!cachedMem || cachedRev !== rev) {
    const memory = cliCard.readAgentCliUpdateCardMemory()
    cachedMem = { memory, seen: new Set(memory.seen) }
    cachedRev = rev
  }
  return cachedMem
}
export function dismissPillClis(rows: readonly Row[]): void {
  const keys = rows.flatMap((r) => [
    ...(offerKey(r) ? [offerKey(r)!] : []),
    ...(r.run?.phase === 'failed' ? [cliFailureKey(r.hostKey, r.agent, r.run.finishedAt)] : [])
  ])
  if (!keys.length) {
    return
  }
  const seen = new Set([...readPillMemory().seen, ...keys])
  const memory: cliCard.AgentCliUpdateCardMemory = { closedAt: Date.now(), seen: [...seen] }
  cliCard.writeAgentCliUpdateCardMemory(memory)
  cachedMem = { memory, seen }
  cachedRev = cliCard.agentCliUpdateCardMemoryRev()
}

const appVerOf = (s: UpdateStatus): string | null =>
  s.state === 'error' && s.recovery?.kind === 'linux-package-install'
    ? s.recovery.version
    : 'version' in s && s.version
      ? s.version
      : null

/** Allocation-free desktop status classifier; ignores download `percent` ticks. */
export function classifyAppKind(st: PillState, isWeb: boolean) {
  const { updateStatus: s, dismissedUpdateVersion: dv, updateUserInitiatedCycle: cyc } = st
  if (isWeb) {
    return null
  }
  const req = Boolean(s.requiredByTeam || s.requiredByOrca)
  const ver = appVerOf(s)
  const hide = !req && ver !== null && dv === ver && !cyc
  if (s.state === 'downloading') {
    return s.automaticDownload ? null : ('dl' as const)
  }
  if (s.state === 'available') {
    return s.automaticDownload || hide
      ? null
      : s.externallyManaged
        ? ('avail-man' as const)
        : ('avail' as const)
  }
  if (s.state === 'downloaded') {
    return s.installing
      ? s.automaticDownload
        ? null
        : ('prep' as const)
      : hide
        ? null
        : ('ready' as const)
  }
  if (s.state !== 'error' || s.messageCode === 'releaseNotReady') {
    return null
  }
  if (s.installBlock) {
    return hide ? null : ('wait' as const)
  }
  if ((s.installOnQuit && s.version) || s.recovery?.kind === 'linux-package-install') {
    return hide ? null : ('ready-man' as const)
  }
  const quiet = (s.automaticDownload && s.retryAction !== 'install') || (!cyc && !s.version)
  return hide || (!req && !s.userInitiated && quiet) ? null : ('fail' as const)
}

const isDone = (h: cliRuns.AgentCliUpdateHost | undefined, a: Agent) =>
  Boolean(h && (h.updated?.[a] || !h.updates.some((u) => u.agent === a)))

const unseenOfferClosedAt = (hosts: PillState['agentCliUpdates'], mem?: PillMem): number => {
  for (const [hk, h] of hosts) {
    if (!h.updates.length) {
      continue
    }
    const m = (mem ??= readPillMemory())
    if (
      !m.seen.size ||
      h.updates.some((u) => !m.seen.has(`${hk}\n${u.agent}\n${u.latestVersion}`))
    ) {
      return m.memory.closedAt
    }
  }
  return -1
}

/** Returns a constant wake timestamp when unseen CLI offers are waiting on cooldown, else 0. */
export function selectPillCooldownWakeAt(s: PillState, o?: PillOpts, _rev?: number): number {
  const at = unseenOfferClosedAt(s.agentCliUpdates, o?.mem)
  return at > 0 && at + DAY > (o?.now ?? Date.now()) ? at + DAY : 0
}

/** Allocation-free primitive boolean selector for `SidebarUpdatePillGate`. */
export function selectHasSidebarUpdatePill(
  s: PillState,
  session?: PillSession | null,
  o?: PillOpts,
  _rev?: number
): boolean {
  if (classifyAppKind(s, o?.isWeb ?? isPairedWebClientWindow())) {
    return true
  }
  const hosts = s.agentCliUpdates
  if (
    session?.exiting ||
    session?.targets.some((x) => {
      const h = hosts.get(x.hostKey)
      return Boolean(h && (h.runs[x.agent] || isDone(h, x.agent)))
    })
  ) {
    return true
  }
  let mem = o?.mem
  for (const [hk, h] of hosts) {
    for (const a of cliDef.AGENT_CLI_UPDATE_AGENTS) {
      const r = h.runs[a]
      if (
        r &&
        (r.phase !== 'failed' ||
          !(mem ??= readPillMemory()).seen.has(cliFailureKey(hk, a, r.finishedAt)))
      ) {
        return true
      }
    }
  }
  const at = unseenOfferClosedAt(hosts, mem)
  return at >= 0 && (at <= 0 || Math.min(DAY, Math.max(0, at + DAY - (o?.now ?? Date.now()))) === 0)
}

export function deriveSidebarUpdatePillView(
  st: PillState,
  groups: readonly cliList.AgentCliUpdateGroup[],
  session: PillSession | null,
  mem: PillMem = readPillMemory(),
  o: PillOpts = {}
) {
  const { updateStatus: s, agentCliUpdates: hosts } = st
  const { isWeb = isPairedWebClientWindow(), t = translate } = o
  const prod = (a: Agent) => agentCliProductName(a, t, 'short')
  const appKind = classifyAppKind(st, isWeb)
  const appVer = appKind ? appVerOf(s) : null
  const appUp = appKind === 'dl' || appKind === 'prep'
  const rows = groups.flatMap((g) => g.rows)
  const keys = rows.flatMap((r) => offerKey(r) ?? [])
  const vis =
    keys.length > 0 &&
    cardWait(keys, mem.memory, mem.memory.closedAt <= 0 ? DAY : (o.now ?? Date.now())) === 0
  const busy = rows.filter(isBusy)
  const localCliBusy = busy.some((r) => r.hostKey === '')
  const isFail = (r: Row) =>
    r.run?.phase === 'failed' && !mem.seen.has(cliFailureKey(r.hostKey, r.agent, r.run.finishedAt))
  const failed = rows.filter(isFail)
  const offers = vis ? rows.filter((r) => r.update && !isBusy(r) && r.run?.phase !== 'failed') : []
  const startable = offers.filter(isStartable)
  const cliGroups = groups
    .map((g) => ({
      ...g,
      rows: g.rows.filter(
        (r) => isBusy(r) || isFail(r) || (vis && Boolean(r.update) && r.run?.phase !== 'failed')
      )
    }))
    .filter((g) => g.rows.length > 0)
  const updateAllRows = cliGroups.flatMap((g) => g.rows).filter(isStartable)
  const dismissAppVer = appKind && !appUp && !s.requiredByTeam && !s.requiredByOrca ? appVer : null
  const liveTargets = session?.targets.filter((x) => hosts.has(x.hostKey)) ?? []
  const doneN = liveTargets.filter(
    (x) => !isBusy({ run: hosts.get(x.hostKey)?.runs[x.agent] ?? null })
  ).length
  const sessionBusy = liveTargets.length > 0 && doneN < liveTargets.length

  let phase: 'updating' | 'failed' | 'offer' | 'done' | null = null
  let label = ''
  let title: string | undefined
  let ak: 'update' | 'restart' | 'retry' | null = null

  if (appUp || busy.length > 0) {
    phase = 'updating'
    const n = Math.max(liveTargets.length, busy.length)
    const p = s.state === 'downloading' ? Math.max(0, Math.min(100, Math.round(s.percent))) : 0
    label =
      !busy.length && appKind === 'dl'
        ? t('sidebarPill.dl', 'Downloading {{p}}%', { p })
        : !busy.length && appKind === 'prep'
          ? t('sidebarPill.prep', 'Preparing…')
          : !appUp && n > 1
            ? t('sidebarPill.prog', 'Updating {{c}}/{{n}}…', { c: Math.min(doneN + 1, n), n })
            : t('agentCliUpdate.updating', 'Updating…')
  } else if (appKind === 'fail' || failed.length > 0) {
    phase = 'failed'
    const count = (appKind === 'fail' ? 1 : 0) + failed.length
    label = failed.length
      ? t('statusBar.attention.failed', '{{count}} failed', {
          count,
          defaultValue_one: '{{count}} failed'
        })
      : t('sidebarPill.orcaFail', 'Orca failed')
    ak = 'retry'
  } else if (appKind || offers.length > 0) {
    phase = 'offer'
    if (appKind && offers.length > 0) {
      label = t('statusBar.attention.updatesCount', '{{count}} updates', {
        count: 1 + offers.length,
        defaultValue_one: '{{count}} update'
      })
      ak = startable.length > 0 || appKind === 'avail' ? 'update' : null
    } else if (appKind === 'ready' || appKind === 'ready-man') {
      label = t('sidebarPill.ready', 'Orca ready')
      title = appVer ? t('sidebarPill.readyTitle', 'Orca v{{v}} ready', { v: appVer }) : undefined
      ak = appKind === 'ready' ? 'restart' : null
    } else if (appKind) {
      label =
        appKind === 'wait'
          ? t('updates.installBlock.waitingLabel', 'Update waiting')
          : t('sidebarPill.avail', 'Orca update')
      ak = appKind === 'avail' ? 'update' : null
    } else if (offers.length === 1 && offers[0]) {
      const ok = isStartable(offers[0])
      label = ok
        ? prod(offers[0].agent)
        : t('sidebarPill.cliMan', '{{product}} update', { product: prod(offers[0].agent) })
      ak = ok ? 'update' : null
    } else {
      label = t('agentCliUpdate.statusCount', '{{count}} CLI updates', {
        count: offers.length,
        defaultValue_one: '{{count}} CLI update'
      })
      ak = startable.length > 0 ? 'update' : null
    }
  } else if (
    session &&
    liveTargets.some(
      (x) => !hosts.get(x.hostKey)?.runs[x.agent] && isDone(hosts.get(x.hostKey), x.agent)
    )
  ) {
    phase = 'done'
    const one = liveTargets.length === 1 ? liveTargets[0] : null
    label = one
      ? t('sidebarPill.cliDone', '{{product}} updated', { product: prod(one.agent) })
      : t('agentCliUpdate.toastDone', '{{count}} CLIs updated', {
          count: liveTargets.length,
          defaultValue_one: '{{count}} CLI updated'
        })
  }
  if (!phase) {
    return null
  }
  const actLabel =
    ak === 'update'
      ? t('agentCliUpdate.update', 'Update')
      : ak === 'restart'
        ? t('sidebarPill.restart', 'Restart')
        : t('common.retry', 'Retry')
  const action = ak
    ? { kind: ak, label: actLabel, disabled: ak === 'restart' && localCliBusy }
    : null
  const actionRows = phase === 'failed' ? failed : ak === 'update' ? startable : []
  const canDismiss =
    (phase === 'offer' || phase === 'failed') &&
    (Boolean(dismissAppVer) || offers.length > 0 || failed.length > 0)
  return {
    phase,
    label,
    title,
    action,
    appKind,
    appVer,
    cliGroups,
    actionRows,
    updateAllRows,
    localCliBusy,
    sessionBusy,
    dismissAppVer,
    canDismiss
  }
}
