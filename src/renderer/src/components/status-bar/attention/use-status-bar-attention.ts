import { useMemo, useState, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useRemoteServerUpdates } from '@/runtime/hosts/updates/use-remote-server-updates'
import { useOutdatedServers } from '@/runtime/hosts/updates/use-outdated-servers'
import { useShallow } from '@/store/shallow'
import { wslHostsAvailable } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useAgentCliUpdateGroups } from '@/components/agent-cli-update/use-agent-cli-update-groups'
import {
  localNativeChatRestartStore,
  useLocalRestartOffersEnabled,
  useNativeChatRestartOffer,
  useNativeChatRestartRun
} from '../../native-chat-recovery/offers/native-chat-resume-on-restart-store'
import type { NativeChatRestartStore } from '../../native-chat-recovery/offers/native-chat-restart-runtime-store'
import type { NativeChatRestartOffer } from '../../native-chat-recovery/offers/native-chat-restart-host-offer'
import { useNativeChatRestartRuntimes } from '../../native-chat-recovery/offers/native-chat-restart-runtimes'
import type { ResumeRun } from '../../native-chat-recovery/runs/native-chat-resume-run'
import { useLatestSkillUpdateRun } from '../../skills/freshness/skill-update-run-store'
import { agentCliUpdateOfferedRow } from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { isUpdateCardVisible } from '../../maintenance/update-card/update-card-visibility'
import { withoutDownloadTicks } from '../../maintenance/update-card/AppUpdateProgress'
import type { AgentCliUpdateGroup } from '../updates/AgentCliUpdateList'
import {
  attentionHostRevision,
  resumeHostHasItems,
  summarizeResumeHost,
  type AttentionUpdateFact,
  type ResumeHostSummary
} from './attention-summary'
import {
  agentCliUpdatesFact,
  appUpdateRowNotice,
  outdatedServersNotice,
  serverUpdatesNotice,
  skillUpdateNotice,
  wslRuntimeUpdatesNotice,
  type AttentionUpdateNotice
} from './attention-update-notices'
import { pendingWslRuntimeUpdateHostIds } from './wsl-runtime-update-hosts'

export type AttentionHost = Readonly<{
  key: string
  /** Null for this computer. */
  name: string | null
  /** The pill only resumes, retries and reopens the host's resume list. */
  store: Pick<
    NativeChatRestartStore,
    'startNativeChatRestartContinue' | 'reopenNativeChatRestartOffer'
  >
  summary: ResumeHostSummary
  revision: string
}>

export type StatusBarAttention = Readonly<{
  hosts: readonly AttentionHost[]
  notices: readonly AttentionUpdateNotice[]
  cliGroups: readonly AgentCliUpdateGroup[]
  /** How many agent CLI updates wait, and whether one failed; null when none. */
  cliFact: AttentionUpdateFact | null
}>

type StoreSnapshot = Readonly<{
  offer: NativeChatRestartOffer
  run: ResumeRun | null
}>

// Keyed by the runtime list, so every paired computer is read through one subscription.
const snapshotCache = new WeakMap<readonly NativeChatRestartStore[], readonly StoreSnapshot[]>()

/** The same list object while its stores are the same, so subscriptions survive re-renders. */
function useStableStores(
  stores: readonly NativeChatRestartStore[]
): readonly NativeChatRestartStore[] {
  const [stable, setStable] = useState(stores)
  const same = stable.length === stores.length && stable.every((store, i) => store === stores[i])
  if (!same) {
    setStable(stores)
  }
  return same ? stable : stores
}

/** A server resuming its own agents stays quiet until it reports what it left. */
function shownRun(store: NativeChatRestartStore): ResumeRun | null {
  const run = store.getNativeChatRestartRun()
  return run?.startedBy === 'launch' && run.inFlight ? null : run
}

function useRestartStoreSnapshots(
  stores: readonly NativeChatRestartStore[]
): readonly StoreSnapshot[] {
  const source = useMemo(
    () => ({
      subscribe: (listener: () => void) => {
        const unsubscribes = stores.map((store) => store.subscribe(listener))
        return () => unsubscribes.forEach((unsubscribe) => unsubscribe())
      },
      read: (): readonly StoreSnapshot[] => {
        const previous = snapshotCache.get(stores)
        // Why: React reads the snapshot on every render; allocate only when a store changed.
        if (
          previous?.length === stores.length &&
          previous.every(
            (entry, i) =>
              entry.offer === stores[i]!.getNativeChatRestartOffer() &&
              entry.run === shownRun(stores[i]!)
          )
        ) {
          return previous
        }
        const next = stores.map((store) => ({
          offer: store.getNativeChatRestartOffer(),
          run: shownRun(store)
        }))
        snapshotCache.set(stores, next)
        return next
      }
    }),
    [stores]
  )
  return useSyncExternalStore(source.subscribe, source.read, source.read)
}

/** Everything the status bar's attention pill reports: agents to resume per computer, and updates. */
export function useStatusBarAttention(): StatusBarAttention {
  const t = useTranslate()
  const localEnabled = useLocalRestartOffersEnabled()
  // Also starts this launch's resume offer, as the status bar always has.
  const localOffer = useNativeChatRestartOffer(localEnabled, localNativeChatRestartStore)
  const localRun = useNativeChatRestartRun(localNativeChatRestartStore)
  const runtimes = useNativeChatRestartRuntimes()
  const remote = useRestartStoreSnapshots(useStableStores(runtimes.map((runtime) => runtime.store)))

  const updateStatus = useAppStoreKey('updateStatus', useShallow(withoutDownloadTicks))
  const installFailure = useAppStoreKey('updateInstallFailure')
  const retryingVersion = useAppStoreKey('updateRetryVersion')
  const cardVisible = useAppStoreFields(
    [
      'updateStatus',
      'updateInstallFailure',
      'dismissedUpdateVersion',
      'updateUserInitiatedCycle',
      'updateCardCollapsed'
    ],
    (state) =>
      isMainWindow() &&
      state.updateStatus.state !== 'checking' &&
      isUpdateCardVisible({
        status: state.updateStatus,
        installFailure: state.updateInstallFailure,
        dismissedVersion: state.dismissedUpdateVersion,
        updateUserInitiatedCycle: state.updateUserInitiatedCycle,
        collapsed: state.updateCardCollapsed,
        statusBarShown: true
      })
  )
  const serverUpdates = useRemoteServerUpdates()
  const outdatedServers = useOutdatedServers()
  const serversRunning = useAppStoreKey('remoteServerUpdatesRunning')
  const wslPendingHostIds = useAppStore(
    useShallow((state) => pendingWslRuntimeUpdateHostIds(state, wslHostsAvailable()))
  )
  const skillRun = useLatestSkillUpdateRun()
  const cliUpdateGroups = useAgentCliUpdateGroups()
  const cliGroups = useMemo(
    () =>
      cliUpdateGroups.map((group) => ({
        ...group,
        rows: group.rows.map(agentCliUpdateOfferedRow)
      })),
    [cliUpdateGroups]
  )

  const hosts = useMemo(() => {
    const all: AttentionHost[] = []
    if (localEnabled) {
      const summary = summarizeResumeHost(localOffer, localRun)
      all.push({
        key: 'local',
        name: null,
        store: localNativeChatRestartStore,
        summary,
        revision: attentionHostRevision(localOffer.listedAt, summary)
      })
    }
    runtimes.forEach((runtime, index) => {
      const snapshot = remote[index]
      if (snapshot) {
        const summary = summarizeResumeHost(snapshot.offer, snapshot.run)
        all.push({
          key: runtime.environment.id,
          name: runtime.environment.name,
          store: runtime.store,
          summary,
          revision: attentionHostRevision(snapshot.offer.listedAt, summary)
        })
      }
    })
    return all.filter((host) => resumeHostHasItems(host.summary))
  }, [localEnabled, localOffer, localRun, runtimes, remote])

  const otherNotices = useMemo(
    () =>
      [
        serverUpdatesNotice([...serverUpdates.values()], serversRunning, t),
        outdatedServersNotice(outdatedServers, t),
        wslRuntimeUpdatesNotice(wslPendingHostIds, t),
        skillUpdateNotice(skillRun, t)
      ].filter((notice): notice is AttentionUpdateNotice => notice !== null),
    [serverUpdates, serversRunning, outdatedServers, wslPendingHostIds, skillRun, t]
  )
  const notices = useMemo(() => {
    const app = appUpdateRowNotice(updateStatus, installFailure, retryingVersion, cardVisible, t)
    return app ? [app, ...otherNotices] : otherNotices
  }, [updateStatus, installFailure, retryingVersion, cardVisible, t, otherNotices])
  const cliFact = useMemo(
    () => agentCliUpdatesFact(cliGroups.flatMap((group) => group.rows)),
    [cliGroups]
  )

  return { hosts, notices, cliGroups, cliFact }
}
