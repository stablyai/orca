import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  AGENT_SESSION_HOST_STATUS_COPY as HOST_STATUS_COPY,
  type AgentSessionHostStatusPresentation
} from '../../../../../../shared/agent-session/view/agent-session-host-status-rows'
import { AGENT_CLI_UPDATE_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch/installation/agent-cli-update'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { NativeChatNoticeCard } from './NativeChatNoticeCard'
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
      return t(
        'components.native-chat.notices.dshSandboxKept',
        'This chat was saved with the DeepSeek Harness sandbox on, so commands and file changes start in the sandbox. With Full access, requests to run outside it are approved automatically. To work without the sandbox, start a new chat.'
      )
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
  // A row Orca can only explain has no update to start.
  const explained = update?.update?.message
  const running = update?.run?.phase === 'running' || update?.run?.phase === 'queued'
  const failed = update?.run?.phase === 'failed'
  const text = updated
    ? t(
        'components.native-chat.notices.antigravityUpdated',
        'Antigravity CLI updated. Start a new chat to use the new version.'
      )
    : hostStatusText(presentation, t)
  return (
    <NativeChatNoticeCard
      tone={updated ? 'success' : 'warning'}
      words={text}
      recovery={
        explained ? (
          <p className="select-text text-chat-foreground-faint">{explained}</p>
        ) : update ? (
          <>
            <Button
              type="button"
              size="toolbar"
              disabled={running}
              onClick={() => void update.start()}
            >
              {running ? <LoadingSpinner className="size-3.5" /> : null}
              {running
                ? t('agentCliUpdate.updating', 'Updating…')
                : failed
                  ? t('agentCliUpdate.tryAgain', 'Try again')
                  : t('agentCliUpdate.update', 'Update')}
            </Button>
            {failed ? (
              <Button
                type="button"
                variant="ghost-destructive"
                size="toolbar"
                onClick={() => update.openFailure()}
              >
                {t('agentCliUpdate.failedChipLabel', 'Update failed: view error')}
              </Button>
            ) : null}
          </>
        ) : null
      }
    />
  )
}
