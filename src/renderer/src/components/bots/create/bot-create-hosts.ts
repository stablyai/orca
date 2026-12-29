// The computers New bot can make a bot on, why the others can't yet, and whose Orca account each runs under.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getTranslatedExecutionHostLabel,
  translateHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-label'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useBotWslSetup, type BotWslSetup } from '../hosts/use-bot-wsl-setup'
import { useBotWslWakes } from '../hosts/use-bot-wsl-wakes'
import { useBotCreateDefaultHost } from './bot-create-default-host'
import { useServerAccounts } from './bot-create-server-accounts'

export type BotCreateHostBlock = 'offline' | 'no-bots' | 'needs-server'

export type BotCreateHost = {
  hostId: ExecutionHostId
  label: string
  /** This window's own computer: in Orca Web, its one server. */
  own?: boolean
  /** Why a bot can't be made there now; absent when it can. */
  blocked?: BotCreateHostBlock
  /** The paired server's environment; absent for this computer. */
  environmentId?: string
  /** Its WSL distro, for a WSL host. */
  wslDistro?: string
  /** Its OS, once known. */
  platform?: NodeJS.Platform | null
  /** The host keeps paths the Windows way; absent for this app's own, which knows its own. */
  windows?: boolean
  /** A WSL host main reports `idle` (its server exited with nothing using it, which includes Orca's
   *  idle stop): unreachable now, but picking it wakes it, so it can be picked. */
  sleeping?: boolean
  /** A sleeping host this dialog is waking: picked, but no bot can be made until it answers. */
  waking?: boolean
}

export type BotCreateHostsInput = Pick<AppState, 'runtimeEnvironments' | 'sshTargetLabels'> & {
  wslHostStatuses?: AppState['wslHostStatuses']
  /** Orca Web's one server (`getPairedWebClientEnvironmentId`): its "this computer", so listed once. */
  webServerId?: string | null
  /** WSL hosts this dialog started waking (`useBotWslWakes`). */
  waking?: ReadonlySet<string>
  runtimeStatusByEnvironmentId: RuntimeStatuses
  settings?: Pick<NonNullable<AppState['settings']>, 'hostSettingOverrides'> | null
  t?: Translate
}

/** Configured computers, with creation available locally and on bot-capable paired servers. */
export function botCreateHosts(input: BotCreateHostsInput): BotCreateHost[] {
  const registry = buildExecutionHostRegistry({
    repos: [],
    settings: null,
    hostSource: 'configured-only',
    sshTargetLabels: input.sshTargetLabels,
    runtimeEnvironments: input.runtimeEnvironments,
    hostLabelOverrides: getHostDisplayLabelOverrides(input.settings)
  })
  const labels = new Map(registry.map((host) => [host.id, host.label]))
  const runtimes = (input.runtimeEnvironments ?? []).map((environment): BotCreateHost => {
    const hostId = toRuntimeExecutionHostId(environment.id)
    const base = {
      hostId,
      label: labels.get(hostId) ?? environment.name,
      environmentId: environment.id,
      own: environment.id === input.webServerId,
      ...(environment.orcadDeployment?.kind === 'wsl'
        ? { wslDistro: environment.orcadDeployment.distro }
        : {})
    }
    const entry = input.runtimeStatusByEnvironmentId?.get(environment.id)
    const connection = runtimeHostConnectionStateForEntry(entry)
    const status =
      connection === 'connected' || connection === 'workspace-window-closed'
        ? lastVerifiedRuntimeStatus(entry)
        : null
    if (!status) {
      // Main's `idle` sleeps; a failure or a distro it reports stopped stays Can't reach.
      if (input.waking?.has(environment.id)) {
        return { ...base, platform: 'linux', waking: true }
      }
      return input.wslHostStatuses?.[environment.id]?.state === 'idle'
        ? { ...base, platform: 'linux', sleeping: true }
        : { ...base, blocked: 'offline' }
    }
    const platform = status.hostPlatform ?? null
    const windows = platform === 'win32'
    if (!status.capabilities?.includes(BOTS_CREATE_RUNTIME_CAPABILITY)) {
      return { ...base, platform, windows, blocked: 'no-bots' }
    }
    return { ...base, platform, windows }
  })
  const sshOnly = registry
    .filter((host) => host.kind === 'ssh' && !host.mergedIntoHostId)
    .map((host): BotCreateHost => ({
      hostId: host.id,
      label: host.label,
      blocked: 'needs-server'
    }))
  if (input.webServerId) {
    return [...runtimes, ...sshOnly]
  }
  return [
    {
      hostId: LOCAL_EXECUTION_HOST_ID,
      label: translateHostDisplayLabel(registry[0], input.t),
      own: true,
      platform: getRendererAppPlatform()
    },
    ...runtimes,
    ...sshOnly
  ]
}

/** Why a bot can't go on `host`, naming it; `updatable` when the server-update dialog can update it. */
export function botCreateHostBlockedHint(
  host: BotCreateHost,
  updatable: boolean,
  t: Translate = translate
): string | null {
  if (host.blocked === 'offline') {
    return t('bots.new.hostUnreachable', 'Can’t reach {{host}}', { host: host.label })
  }
  if (host.blocked === 'no-bots') {
    return updatable
      ? t('bots.new.hostUpdate', 'Update Orca on {{host}}', { host: host.label })
      : t('bots.new.hostNoBots', 'Orca on {{host}} can’t run bots yet', { host: host.label })
  }
  if (host.blocked === 'needs-server') {
    return t(
      'bots.new.hostNeedsServerHint',
      'Set up an Orca server on {{host}} in Settings → Remote Orca Servers to run bots.',
      {
        host: host.label
      }
    )
  }
  return null
}

export type BotCreateHostChoice = {
  hosts: readonly BotCreateHost[]
  host: BotCreateHost
  setHostId: (hostId: ExecutionHostId) => void
  /** The server's own Orca account, shown when it differs from this app's: the bot runs as it. */
  otherAccount: string | null
  /** `otherAccount` for each listed host whose account was read. */
  otherAccountOf: (hostId: ExecutionHostId) => string | null
  /** The list is shown: read every ready server's account, once. */
  setListing: (listing: boolean) => void
  /** The owner's default host when it can't take a bot now, so this computer was picked instead. */
  defaultUnavailable: BotCreateHost | null
  /** A distro picked under Add host, being set up as a host in place. */
  wslSetup: BotWslSetup
  /** That setup still runs (or failed): no bot can be made until a computer is settled. */
  busy: boolean
  /** The owner explicitly picked a different host from the starting default (or started a WSL setup). */
  dirty?: boolean
  reset: () => void
}

/** Each server's environment by its host id, built once per host list: the Computer list looks one up
 *  per row, so a scan per row would grow with the square of the hosts. */
export function serverEnvironmentIndex(
  hosts: readonly BotCreateHost[]
): ReadonlyMap<ExecutionHostId, string> {
  const index = new Map<ExecutionHostId, string>()
  for (const host of hosts) {
    if (host.environmentId) {
      index.set(host.hostId, host.environmentId)
    }
  }
  return index
}

/** Where a new bot goes: `initialHostId`, else the default host for new projects (a WSL host for an
 *  owner who works in WSL, so the bot runs the agent signed in there, not this computer's own), until
 *  the owner picks another; `only` limits the list. */
export function useBotCreateHost(
  open: boolean,
  only?: readonly ExecutionHostId[],
  initialHostId?: ExecutionHostId,
  offerHost?: BotCreateHost
): BotCreateHostChoice {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeStatusByEnvironmentId = useRuntimeStatusByEnvironmentId()
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const wslHostStatuses = useAppStoreKey('wslHostStatuses')
  const settings = useAppStoreKey('settings', (settings) => settings?.hostSettingOverrides)
  const ownEmail = useAppStoreKey('orcaProfileAuthStatus', (orcaProfileAuthStatus) =>
    orcaProfileAuthStatus?.state === 'connected' ? orcaProfileAuthStatus.cloud?.email : undefined
  )
  const onlyKey = only?.join('\n')
  const t = useTranslate()
  const wakes = useBotWslWakes()
  const { waking, wake } = wakes
  const hosts = useMemo(() => {
    const all = botCreateHosts({
      runtimeEnvironments,
      runtimeStatusByEnvironmentId,
      sshTargetLabels,
      wslHostStatuses,
      waking,
      webServerId: getPairedWebClientEnvironmentId({ runtimeEnvironments }),
      settings: { hostSettingOverrides: settings },
      t
    })
    const allowed = onlyKey?.split('\n')
    return allowed
      ? all.filter(
          (host) =>
            host.blocked !== 'needs-server' &&
            (allowed.includes(host.hostId) ||
              (host.own && allowed.includes(LOCAL_EXECUTION_HOST_ID)))
        )
      : all
  }, [
    runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    sshTargetLabels,
    wslHostStatuses,
    waking,
    settings,
    onlyKey,
    t
  ])
  // Null follows the starting host: `initialHostId`, else the default one.
  const [picked, setHostId] = useState<ExecutionHostId | null>(null)
  const startHost = useBotCreateDefaultHost(hosts, open)
  const defaultHostId = initialHostId ?? startHost.hostId
  const hostId = picked ?? defaultHostId
  // The pick a WSL setup started from, given back when that setup is cancelled.
  const pickedBeforeSetup = useRef<ExecutionHostId | null>(null)
  const pickAddedWslHost = useCallback(
    (environmentId: string) => setHostId(toRuntimeExecutionHostId(environmentId)),
    []
  )
  const restorePick = useCallback(() => setHostId(pickedBeforeSetup.current), [])
  const wslSetup = useBotWslSetup(pickAddedWslHost, restorePick)
  const [listing, setListing] = useState(false)
  // An offer keeps the selected computer if its pairing disappears.
  const host = hosts.find((entry) => entry.hostId === hostId && entry.blocked !== 'needs-server') ??
    (offerHost ? { ...offerHost, hostId, blocked: 'offline' as const } : hosts[0]) ??
      // A group can pin the dialog to a single server that disappears while it is open.
      { hostId, label: getTranslatedExecutionHostLabel(hostId, t), blocked: 'offline' as const }
  const asked = hosts
    .filter((entry) => !entry.blocked && (listing || entry.hostId === host.hostId))
    .flatMap((entry) => (entry.environmentId ? [entry.environmentId] : []))
  const accounts = useServerAccounts(asked, open)
  // A sleeping host picked (or picked already, or gone idle while open) is the owner using it: wake it,
  // once; a failed wake waits for a re-pick or a new sleep (`botWslMayAutoWake`).
  // The default host is never woken: opening New bot doesn't start a distro.
  const sleepingPick =
    open &&
    (picked ?? initialHostId) &&
    host.sleeping &&
    host.environmentId &&
    wakes.mayAutoWake(host.environmentId)
      ? host.environmentId
      : undefined
  useEffect(() => {
    if (sleepingPick) {
      wake(sleepingPick)
    }
  }, [sleepingPick, wake])
  const environmentOf = useMemo(() => serverEnvironmentIndex(hosts), [hosts])
  const otherAccountOf = (id: ExecutionHostId): string | null => {
    const environmentId = environmentOf.get(id)
    const email = environmentId ? accounts.get(environmentId) : null
    return email && email.toLowerCase() !== ownEmail?.toLowerCase() ? email : null
  }
  return {
    hosts,
    host,
    setHostId: (next) => {
      // Another pick leaves a setup to finish on its own; this dialog stops following it.
      wslSetup.finish()
      const environmentId = environmentOf.get(next)
      if (environmentId) {
        wakes.forget(environmentId)
      }
      setHostId(next)
    },
    otherAccount: host.blocked ? null : otherAccountOf(host.hostId),
    defaultUnavailable: picked || initialHostId ? null : startHost.unavailable,
    otherAccountOf,
    setListing,
    wslSetup: {
      ...wslSetup,
      start: (distro) => {
        pickedBeforeSetup.current = picked
        wslSetup.start(distro)
      }
    },
    busy: wslSetup.state.phase !== 'idle' || Boolean(host.sleeping || host.waking),
    dirty: (picked !== null && picked !== defaultHostId) || wslSetup.state.phase !== 'idle',
    reset: () => {
      wslSetup.finish()
      wakes.reset()
      setHostId(null)
      setListing(false)
    }
  }
}
