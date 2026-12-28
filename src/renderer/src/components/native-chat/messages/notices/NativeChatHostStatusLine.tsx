import { useEffect } from 'react'
import { AlertTriangle, CircleCheck, Loader2 } from 'lucide-react'
import {
  AGENT_SESSION_HOST_STATUS_COPY as HOST_STATUS_COPY,
  type AgentSessionHostStatusPresentation
} from '../../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { AGENT_CLI_UPDATE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  modelCliTooOldWords,
  modelCliUpdateState,
  type OwnCliTooOld
} from '#shared/agent-session/failures/agent-session-model-failure-words'
import {
  useAgentCliUpdate,
  type AgentCliUpdateView
} from '@/components/agent-cli-update/use-agent-cli-update'
import { appStoreActions } from '@/store/actions'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { AgentCliUpdateFailedChip } from '@/components/agent-cli-update/AgentCliUpdateFailedChip'
import { NativeChatActionButton } from '../../composer/controls/NativeChatActionButton'
import { useNativeChatHostSetupView } from '../../host-access/native-chat-host-setup'

function hostStatusText(presentation: AgentSessionHostStatusPresentation, t: Translate): string {
  switch (presentation) {
    case 'history-repaired':
      return t('components.native-chat.notices.historyRepaired', HOST_STATUS_COPY[presentation])
    case 'history-item-too-large':
      return t('components.native-chat.notices.historyItemTooLarge', HOST_STATUS_COPY[presentation])
    case 'continued-outside':
      return t('components.native-chat.notices.continuedOutside', HOST_STATUS_COPY[presentation])
    case 'continued-outside-rewound':
      return t(
        'components.native-chat.notices.continuedOutsideRewound',
        HOST_STATUS_COPY[presentation]
      )
    case 'continued-in-new-home':
      return t('components.native-chat.notices.continuedInNewHome', HOST_STATUS_COPY[presentation])
    case 'antigravity-outdated':
      return t('components.native-chat.notices.antigravityOutdated', HOST_STATUS_COPY[presentation])
    case 'dsh-sandbox-kept':
      return t('components.native-chat.notices.dshSandboxKept', HOST_STATUS_COPY[presentation])
  }
}

const selectHostCanUpdate = (entry: RuntimeEnvironmentStatus | undefined): boolean =>
  lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(AGENT_CLI_UPDATE_RUNTIME_CAPABILITY) ===
  true

export function NativeChatHostStatusLine({
  presentation,
  tone
}: {
  presentation: AgentSessionHostStatusPresentation
  tone?: string
}): React.JSX.Element {
  const t = useTranslate()
  if (tone === 'warning') {
    return <NativeChatWarningHostStatusCard presentation={presentation} />
  }
  // The look of any other host status line; only the words are the reader's.
  return (
    <p className="min-w-0 max-w-full select-text text-sm text-chat-foreground-faint [overflow-wrap:anywhere]">
      {hostStatusText(presentation, t)}
    </p>
  )
}

function NativeChatWarningHostStatusCard({
  presentation
}: {
  presentation: AgentSessionHostStatusPresentation
}): React.JSX.Element {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const environmentId = setup?.host?.kind === 'environment' ? setup.host.environmentId : null
  const remoteHostCanUpdate = useRuntimeHostStatusViewSelector(environmentId, selectHostCanUpdate)
  const hostCanUpdate = environmentId === null || remoteHostCanUpdate
  const updated = presentation === 'antigravity-outdated' && setup?.update?.updated === true
  const update =
    presentation === 'antigravity-outdated' && hostCanUpdate && !updated
      ? (setup?.update ?? null)
      : null
  const text = updated
    ? t(
        'components.native-chat.notices.antigravityUpdated',
        'Antigravity CLI updated. Start a new chat to use the new version.'
      )
    : hostStatusText(presentation, t)
  return (
    <CliUpdateCard
      text={text}
      updated={updated}
      update={update}
      // A row Orca can only explain has no update to start.
      explained={update?.update?.message}
    />
  )
}

function modelCliTooOldText(words: ReturnType<typeof modelCliTooOldWords>, t: Translate): string {
  switch (words.copy) {
    case 'requiresVersion':
      return t(
        'components.native-chat.notices.modelRequiresCliVersion',
        '{{model}} requires {{cli}} {{minVersion}} or later.',
        words.values
      )
    case 'requiresNewer':
      return t(
        'components.native-chat.notices.modelRequiresNewerCli',
        '{{model}} requires a newer {{cli}}.',
        words.values
      )
    case 'updated':
      return t(
        'components.native-chat.notices.cliUpdatedSendAgain',
        '{{cli}} updated. Send again.',
        words.values
      )
    case 'updatedNewChat':
      return t(
        'components.native-chat.notices.cliUpdatedNewChat',
        '{{cli}} updated. Start a new chat to use the new version.',
        words.values
      )
  }
}

/** A model the person's own Claude Code or Codex is too old for. */
export function NativeChatModelCliTooOldCard({
  tooOld
}: {
  tooOld: OwnCliTooOld
}): React.JSX.Element {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const target = setup?.host
  const { agent } = tooOld
  // By the refusing agent: the chat may have switched to another since.
  const view = useAgentCliUpdate(target, agent)
  useEffect(() => {
    if (target) {
      void appStoreActions.checkAgentCliUpdatesOnOpen(target, { agents: [agent] })
    }
  }, [target, agent])
  const { updated, offered, blocked } = modelCliUpdateState(tooOld, {
    updates: view.update ? [view.update] : [],
    channelLags: view.channelLag ? [view.channelLag] : [],
    runs: view.run ? { [agent]: view.run } : {},
    updated: view.updated ? { [agent]: true } : {}
  })
  const words = modelCliTooOldWords(
    tooOld,
    // Orca keeps the old agent while it has background work.
    updated ? (setup?.backgroundWork ? 'updatedNewChat' : 'updated') : undefined
  )
  return (
    <CliUpdateCard
      text={modelCliTooOldText(words, t)}
      updated={updated}
      update={offered ? view : null}
      explained={blocked}
    />
  )
}

function CliUpdateCard({
  text,
  updated,
  update,
  explained
}: {
  text: string
  updated: boolean
  update: AgentCliUpdateView | null
  explained: string | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const running = update?.run?.phase === 'running' || update?.run?.phase === 'queued'
  const failed = update?.run?.phase === 'failed'
  return (
    <div
      className={cn(
        'space-y-2 text-sm text-chat-foreground',
        !updated && 'rounded-md border border-border bg-muted/20 p-3',
        updated ? 'text-chat-foreground-faint' : 'text-chat-warning'
      )}
    >
      <div className="flex items-start gap-2">
        {updated ? (
          <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-status-success" />
        ) : (
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        )}
        <p className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
          {text}
        </p>
      </div>
      {explained ? (
        <p className="select-text text-chat-foreground-faint">{explained}</p>
      ) : update ? (
        <div className="flex flex-wrap items-center gap-2">
          {failed ? <AgentCliUpdateFailedChip onOpen={() => update.openFailure()} /> : null}
          <NativeChatActionButton disabled={running} onClick={() => void update.start()}>
            {running ? <Loader2 className="animate-spin" /> : null}
            {running
              ? t('agentCliUpdate.updating', 'Updating…')
              : failed
                ? t('agentCliUpdate.tryAgain', 'Try again')
                : t('agentCliUpdate.update', 'Update')}
          </NativeChatActionButton>
        </div>
      ) : null}
    </div>
  )
}
