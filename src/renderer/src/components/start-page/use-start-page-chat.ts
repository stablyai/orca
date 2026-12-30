import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { useEffect, useMemo, useState } from 'react'
import { useNewChatOptionSnapshot } from '@/components/native-chat/session/options/structured/use-new-chat-option-snapshot'
import { sayStartPageSessionOption as say } from '@/components/native-chat/session/options/controls/native-chat-session-option-labels-text'
import { usePickedAgentModel } from '@/components/agent/agent-launch-setup-state'
import { agentUnavailableLabel } from '@/components/agent/agent-model-start-detail'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useHostStructuredAgent } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import type { StartPageComposerProps } from '@/lib/workspace/creation/start-page-composer-props'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { structuredAgentAcceptsImages } from '#shared/agent-session/options/structured-agent-image-support'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentPermissionScopeOrigin } from '#shared/agent-launch/permissions/agent-permission-scopes'
import { parseStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/structured-launch-seed-options'
import { startPageModelPill, unlistedModelName } from './start-page-model-pill'
import type { StartPagePlacementArgs } from './use-start-page-placement'

const LOCAL: RuntimeClientTarget = { kind: 'local' }

type LaunchSeed = ReturnType<typeof parseStructuredLaunchSeedOptions>

/** What a paired server starts a chat with, including the model last picked in one there; `unknown`
 *  until it answers. Without a `selector` there is nothing to ask it about. */
function useHostLaunchSeed(
  target: RuntimeClientTarget | null,
  selector: string | undefined,
  agent: TuiAgent | null
): { seed: LaunchSeed; permissionOrigin?: AgentPermissionScopeOrigin; unknown: boolean } {
  const shown = useAppStateViewActive()
  // Scoped permissions can differ per project or folder on the same host, so key by selector too.
  const key =
    target?.kind === 'environment' && selector && agent
      ? JSON.stringify([target.environmentId, selector, agent])
      : null
  const [answer, setAnswer] = useState<{
    key: string
    seed: LaunchSeed
    permissionOrigin?: AgentPermissionScopeOrigin
  } | null>(null)
  useEffect(() => {
    if (!shown || !key || !target) {
      return
    }
    let current = true
    // `key` is only set with a selector and an agent, which their types cannot say.
    callStructuredAgentSession<RpcResultByMethod['agentSession.createSupport']>(
      target,
      'agentSession.createSupport',
      {
        worktree: selector,
        agent
      } satisfies RpcSendParamsExcept<'agentSession.createSupport', 'worktree' | 'agent'>
    ).then(
      ({ supported, seedOptions, permissionOrigin }) => {
        if (current) {
          const seed = supported ? parseStructuredLaunchSeedOptions(seedOptions) : undefined
          setAnswer({
            key,
            seed,
            ...(supported && permissionOrigin ? { permissionOrigin } : {})
          })
        }
      },
      () => {}
    )
    return () => {
      current = false
    }
  }, [agent, key, selector, shown, target])
  const known = answer !== null && answer.key === key
  return {
    seed: known ? answer.seed : undefined,
    permissionOrigin: known ? answer.permissionOrigin : undefined,
    unknown: key !== null && !known
  }
}

/** What the chat this page would open starts with; nothing for a terminal. */
export function useStartPageChat({
  scope,
  agent,
  choice,
  readPickerInputs,
  worktreeId,
  repoPath
}: {
  scope: string | undefined
  agent: TuiAgent | null
  choice: AgentLaunchChoice | undefined
  readPickerInputs: StartPagePlacementArgs['readPickerInputs']
  worktreeId: string | undefined
  repoPath: string | undefined
}): Pick<StartPageComposerProps, 'modelPill'> & { takesImages: boolean } {
  useUiLanguageRevision(!!scope)
  const t = useTranslate()
  const chatAgent = scope && choice?.route === 'structured-native-chat' ? agent : null
  const picks = useMemo(() => {
    if (!chatAgent) {
      return undefined
    }
    const { launchInputs } = readPickerInputs()
    return launchInputs?.chatSessionOptions ?? launchInputs?.sessionOptions
  }, [chatAgent, readPickerInputs])
  const executionHostId = choice?.executionHostId
  const target = useMemo(
    () => structuredAgentSessionTargetForHost(executionHostId),
    [executionHostId]
  )
  const host = useHostLaunchSeed(
    target,
    worktreeId ? toRuntimeWorktreeSelector(worktreeId) : repoPath && `path:${repoPath}`,
    chatAgent
  )
  const { snapshot, catalog, launchSeed, chosenModel, listed, unavailable } =
    useNewChatOptionSnapshot({
      scope,
      agent: chatAgent,
      picks,
      executionHostId,
      worktreeId,
      cwd: repoPath,
      hostSeed: host.seed,
      hostPermissionOrigin: host.permissionOrigin
    })
  const pickedModel = usePickedAgentModel(chatAgent ?? undefined, executionHostId, chosenModel)
  const hostAgent = useHostStructuredAgent(target ?? LOCAL, chatAgent ?? '')
  const agentLabel = chatAgent ? structuredAgentLabel(chatAgent) : ''
  const status = agentUnavailableLabel(unavailable, t)
  const hasModel = snapshot.some(({ category }) => category === 'model')
  // Until that server answers, only what was picked here is known.
  const seedUnknown = host.unknown && picks?.model === undefined
  return {
    takesImages: chatAgent !== null && structuredAgentAcceptsImages(hostAgent, chatAgent),
    modelPill:
      !chatAgent || (!hasModel && !status)
        ? undefined
        : status
          ? { model: [agentLabel, status].filter(Boolean).join(' · '), options: '' }
          : startPageModelPill({
              agent: chatAgent,
              agentLabel,
              snapshot: seedUnknown ? [] : snapshot,
              catalog,
              chosen: picks?.model ? picks : { ...launchSeed, ...picks },
              listed,
              modelName:
                listed || seedUnknown || !chosenModel
                  ? undefined
                  : unlistedModelName(chatAgent, agentLabel, chosenModel, pickedModel?.label),
              say
            })
  }
}
