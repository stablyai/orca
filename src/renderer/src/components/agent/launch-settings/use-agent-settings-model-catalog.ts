import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  HOST_MODEL_CATALOG_ACCOUNT_SETTINGS,
  withoutUnprovenNewLaunchDefault
} from '../../../../../shared/agent-session/options/model-catalog/host-model-catalog-snapshot-rules'
import { sourceControlActionAgentPicksModel } from '../../../../../shared/source-control/ai/recipes/source-control-action-options'
import { isStructuredOnlyWorkerLaunchPreferences } from '../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import {
  hostModelCatalogAgentGeneration,
  readHostModelCatalogSnapshot,
  subscribeHostModelCatalogForgotten
} from '@/runtime/native-chat/model-catalogs/host-model-catalog-snapshots'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import { subscribeHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { usesModelSpecificAcpEfforts } from '../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  agentPickerListsCliModels,
  readAgentPickerCliModelCatalog
} from '../agent-launch-picker-cli-model-catalog'
import { resolveWorktreeModelDiscoveryRuntime } from '../../native-chat/session/options/catalog/native-chat-session-option-discovery'

const SETTINGS_LAUNCH = { newLaunch: true, seedsModel: true }

function affectsHostModelCatalog(
  mutation: AgentLaunchSettingsMutation | undefined,
  agent: TuiAgent
): boolean {
  return (
    !mutation ||
    ((mutation.type === 'command' ||
      mutation.type === 'environment-set' ||
      mutation.type === 'environment-remove') &&
      mutation.agent === agent)
  )
}

/** The host's account models for a Settings default. `usesSeedModels` says the release's list stands in. */
export function useAgentSettingsModelCatalog(
  agent: TuiAgent,
  target: RuntimeClientTarget | null,
  selectedModel?: string
): {
  catalog: AgentSessionModelCatalogResult | undefined
  usesSeedModels: boolean
  onModelOpenChange: (open: boolean) => void
} {
  const key = target ? `${structuredAgentSessionHostKey(target)}\u0000${agent}` : null
  // Same array until one changes: a new account or command lists different models.
  const accountSettings = useAppStoreFields(
    ['settings'],
    useShallow((state) => HOST_MODEL_CATALOG_ACCOUNT_SETTINGS.map((name) => state.settings?.[name]))
  )
  // A host can change account or refresh with no setting changing here, such as reconnect or Refresh.
  const readGeneration = (): number => (target ? hostModelCatalogAgentGeneration(target, agent) : 0)
  const generation = useSyncExternalStore(subscribeHostModelCatalogForgotten, readGeneration)
  // A paired host's command and environment live in its own settings; re-read, keeping the shown list meanwhile.
  const [hostRevision, setHostRevision] = useState(0)
  const openMenuKey = useRef<string | null>(null)
  const [menuRevision, setMenuRevision] = useState(0)
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const isLocal = target?.kind === 'local'
  useEffect(
    () =>
      environmentId
        ? subscribeHostAgentLaunchSettings((owner, mutation) => {
            if (owner.environmentId === environmentId && affectsHostModelCatalog(mutation, agent)) {
              setHostRevision((revision) => revision + 1)
            }
          })
        : undefined,
    [environmentId, agent]
  )
  const canDiscoverEfforts =
    useStructuredAgentSessionHostCapabilityState(
      usesModelSpecificAcpEfforts(agent) ? target : null,
      AGENT_SESSION_MODEL_EFFORT_DISCOVERY_CAPABILITY
    ) === 'supported'
  const initialSelectedModel = canDiscoverEfforts ? selectedModel : undefined
  const selectedModelRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    selectedModelRef.current = initialSelectedModel
  }, [initialSelectedModel])
  const baseStateRef = useRef<{ loading: boolean; attempted: Set<string> }>({
    loading: false,
    attempted: new Set()
  })
  const [answer, setAnswer] = useState<{
    key: string
    accountSettings: readonly unknown[]
    generation: number
    hostRevision: number
    catalog: AgentSessionModelCatalogResult | undefined
  } | null>(null)
  useEffect(() => {
    // Rebuilt from primitives: callers pass a new target object every render.
    const readTarget: RuntimeClientTarget | null = environmentId
      ? { kind: 'environment', environmentId }
      : isLocal
        ? { kind: 'local' }
        : null
    if (!readTarget || !key) {
      return
    }
    if (
      !sourceControlActionAgentPicksModel(agent) &&
      !(openMenuKey.current === key && isStructuredOnlyWorkerLaunchPreferences(agent))
    ) {
      return
    }
    let stale = false
    const baseState = { loading: true, attempted: new Set<string>() }
    baseStateRef.current = baseState
    const initialModel = selectedModelRef.current
    // Like the launch picker, an agent with no structured chat lists through this machine's CLI;
    // a workspace-less read can't route that to another host, so other hosts keep the seed.
    const cliRuntime =
      isLocal && agentPickerListsCliModels({ agent })
        ? resolveWorktreeModelDiscoveryRuntime(useAppStore.getState(), null)
        : null
    // Not recorded in the new-chat snapshot: an account answer there would drop newer workspace answers.
    // Old hosts refuse waitForListing, so wait only once the host says a listing is running.
    const fetchCatalog = (wait: boolean): Promise<AgentSessionModelCatalogResult> =>
      cliRuntime
        ? readAgentPickerCliModelCatalog(agent, cliRuntime)
        : callStructuredAgentSession<AgentSessionModelCatalogResult>(
            readTarget,
            'agentSession.modelCatalog',
            {
              agent,
              ...(initialModel ? { selectedModel: initialModel } : {}),
              ...(wait ? { waitForListing: true } : {})
            }
          )
    const publish = (catalog?: AgentSessionModelCatalogResult) => {
      setAnswer((previous) => {
        const last = previous?.catalog
        if (
          previous?.key === key &&
          previous.accountSettings === accountSettings &&
          previous.generation === generation &&
          previous.hostRevision === hostRevision &&
          last &&
          last.origin !== 'unknown' &&
          last.models.length &&
          !last.unavailable &&
          !catalog?.unavailable &&
          (!catalog || catalog.origin === 'unknown' || !catalog.models.length)
        ) {
          const { listingInProgress, waitExpired } = catalog ?? {}
          return { ...previous, catalog: { ...last, listingInProgress, waitExpired } }
        }
        return { key, accountSettings, generation, hostRevision, catalog }
      })
    }
    const read = (wait: boolean): void => {
      void fetchCatalog(wait)
        .then((catalog) => {
          if (stale) {
            return
          }
          const settledNow = !catalog.waitExpired && !catalog.listingInProgress
          if (settledNow) {
            baseState.loading = false
            if (initialModel) {
              baseState.attempted.add(initialModel)
            }
          }
          publish(catalog)
          if (!settledNow) {
            read(true)
          }
        })
        .catch(() => {
          if (!stale) {
            baseState.loading = false
            publish()
          }
        })
    }
    read(false)
    return () => {
      stale = true
      baseState.loading = false
    }
  }, [agent, key, environmentId, isLocal, accountSettings, generation, hostRevision, menuRevision])
  const settled =
    answer?.key === key &&
    answer.accountSettings === accountSettings &&
    answer.generation === generation
      ? answer
      : null
  const settledCatalog = settled?.hostRevision === hostRevision ? settled.catalog : undefined
  const demandedModel =
    canDiscoverEfforts &&
    selectedModel &&
    settledCatalog &&
    settledCatalog.origin !== 'unknown' &&
    !settledCatalog.listingInProgress &&
    !settledCatalog.waitExpired &&
    settledCatalog.models.some((row) => row.id === selectedModel && row.effortsKnown === false)
      ? selectedModel
      : undefined
  useEffect(() => {
    const readTarget: RuntimeClientTarget | null = environmentId
      ? { kind: 'environment', environmentId }
      : isLocal
        ? { kind: 'local' }
        : null
    if (
      !readTarget ||
      !key ||
      !demandedModel ||
      !settledCatalog ||
      (isLocal && agentPickerListsCliModels({ agent }))
    ) {
      return
    }
    const baseState = baseStateRef.current
    if (baseState.loading || baseState.attempted.has(demandedModel)) {
      return
    }
    let stale = false
    const read = (wait: boolean): void => {
      void callStructuredAgentSession<AgentSessionModelCatalogResult>(
        readTarget,
        'agentSession.modelCatalog',
        {
          agent,
          selectedModel: demandedModel,
          ...(wait ? { waitForListing: true } : {})
        }
      )
        .then((nextCatalog) => {
          if (stale) {
            return
          }
          if (nextCatalog.waitExpired || nextCatalog.listingInProgress) {
            read(true)
            return
          }
          baseState.attempted.add(demandedModel)
          if (nextCatalog.origin !== 'unknown') {
            setAnswer({ key, accountSettings, generation, hostRevision, catalog: nextCatalog })
          }
        })
        // Keep the existing live catalog if on-demand effort discovery fails.
        .catch(() => {
          if (!stale) {
            baseState.attempted.add(demandedModel)
          }
        })
    }
    read(false)
    return () => {
      stale = true
    }
  }, [
    agent,
    key,
    environmentId,
    isLocal,
    accountSettings,
    generation,
    hostRevision,
    demandedModel,
    settledCatalog
  ])
  // Why not the snapshot once answered: it serves new chats, so it refuses workspace-scoped lists.
  const catalog = settled
    ? settled.catalog && withoutUnprovenNewLaunchDefault(settled.catalog)
    : target
      ? readHostModelCatalogSnapshot(target, agent, SETTINGS_LAUNCH)
      : undefined
  const listed = catalog && catalog.origin !== 'unknown' && catalog.models.length > 0
  const onModelOpenChange = (open: boolean) => {
    openMenuKey.current = open ? key : null
    if (open && key && !baseStateRef.current.loading) {
      setMenuRevision((revision) => revision + 1)
    }
  }
  return { catalog, usesSeedModels: !listed && (!target || settled !== null), onModelOpenChange }
}
