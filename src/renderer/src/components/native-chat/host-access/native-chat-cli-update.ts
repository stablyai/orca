import { createElement, useCallback, useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  useAgentCliUpdate,
  type AgentCliUpdateView
} from '@/components/agent-cli-update/use-agent-cli-update'
import {
  agentCliManualUpdate,
  isAgentCliUpdateAgent
} from '../../../../../shared/agent-launch/installation/agent-cli-update'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import type { AgentSessionModelVersionFloors } from '#shared/agent-session/agent-session-model-catalog-wire'
import type { SessionOptionsCliUpdate } from '../../../../../shared/native-chat/input/native-chat-session-options'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatHostSetup } from './native-chat-host-setup'
import { AgentCliUpdateFailedChip } from '@/components/agent-cli-update/AgentCliUpdateFailedChip'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'

/** The chat's agent CLI update on its host; once current, `onUpdated` relists models and retries a refused start. */
export function useNativeChatCliUpdate(
  target: RuntimeClientTarget | null | undefined,
  agent: string | undefined,
  onUpdated: () => void
): AgentCliUpdateView | null {
  const {
    update,
    channelLag,
    run,
    updated,
    start: startUpdate,
    openFailure: openUpdateFailure
  } = useAgentCliUpdate(target, agent)
  const start = useCallback(
    () =>
      startUpdate().then((landed) => {
        if (landed) {
          onUpdated()
        }
        return landed
      }),
    [startUpdate, onUpdated]
  )
  const openFailure = useCallback(() => openUpdateFailure(start), [openUpdateFailure, start])
  const supported = agent !== undefined && isAgentCliUpdateAgent(agent)
  return useMemo(
    () => (supported ? { update, channelLag, run, updated, start, openFailure } : null),
    [supported, update, channelLag, run, updated, start, openFailure]
  )
}

export function sessionOptionsCliUpdateFromView(
  cliUpdate: AgentCliUpdateView | null,
  /** From the very list on show; without one, Claude gets no named model. */
  floors?: AgentSessionModelVersionFloors
): SessionOptionsCliUpdate | undefined {
  if (!cliUpdate) {
    return undefined
  }
  const { update, run, channelLag: lag } = cliUpdate
  const { agent: behind, installedVersion } = update ?? lag ?? {}
  const missing = floors?.cliVersion === installedVersion ? floors?.models : undefined
  const named = (latest: string | undefined, reached: boolean) => {
    const needed = (missing ?? []).filter(
      (m) => latest && compareAppVersions(latest, m.minVersion) >= 0 === reached
    )
    // One heading names one version, so only the models that need exactly it are named.
    return needed.filter(
      (m) => !needed.some((other) => compareAppVersions(other.minVersion, m.minVersion) > 0)
    )
  }
  const lagged = behind === 'claude' ? named(lag?.channelLatestVersion, false) : lag?.models
  const channelLag = lag && lagged?.length ? { ...lag, models: lagged } : null
  const models = behind === 'claude' ? named(update?.latestVersion, true) : (update?.models ?? [])
  const agent = (models.length ? update?.agent : undefined) ?? channelLag?.agent
  return agent
    ? {
        agent,
        models,
        runnable: update?.runnable === true,
        manual: update ? agentCliManualUpdate(update) : null,
        ...(channelLag ? { channelLag } : {}),
        phase: run?.phase === 'queued' ? 'running' : (run?.phase ?? 'idle'),
        start: () => void cliUpdate.start(),
        openFailure: () => cliUpdate.openFailure()
      }
    : undefined
}

/** Update for a CLI too old to chat, an inline action like Retry; once current, the chat retries. */
export function nativeChatCliUpdateAction(
  tooOld: boolean,
  setup: NativeChatHostSetup | null | undefined,
  t: Translate = translate
): NonNullable<NativeChatComposerNotice['action']> | undefined {
  const update = setup?.update
  // A row Orca can only explain has no update to start; the CLI updates list shows why.
  if (!tooOld || !update || update.update?.message) {
    return undefined
  }
  const running = update.run?.phase === 'running'
  const failed = update.run?.phase === 'failed'
  return {
    label: running
      ? t('agentCliUpdate.updating', 'Updating…')
      : failed
        ? t('agentCliUpdate.tryAgain', 'Try again')
        : t('agentCliUpdate.update', 'Update'),
    disabled: running,
    onClick: () => void update.start(),
    ...(failed
      ? { status: createElement(AgentCliUpdateFailedChip, { onOpen: update.openFailure }) }
      : {})
  }
}
