import { useEffect } from 'react'
import { CircleCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  AGENT_SESSION_HOST_STATUS_COPY as HOST_STATUS_COPY,
  type AgentSessionHostStatusPresentation
} from '#shared/agent-session/view/agent-session-host-status-rows'
import { AGENT_CLI_UPDATE_RUNTIME_CAPABILITY } from '#shared/agent-launch/installation/agent-cli-update'
import {
  lastVerifiedRuntimeStatus,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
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
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { NativeChatNoticeCard, NativeChatNoticeLine } from './NativeChatNoticeCard'
import { useNativeChatHostSetupView } from '../../host-access/native-chat-host-setup'
import { structuredAgentSessionHostPlace } from '../../pane/ownership/use-structured-agent-session-host-label'
import { useNativeChatOrcaStopView } from './native-chat-orca-stop-context'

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
    case 'needsUpdate':
      return t(
        'components.native-chat.notices.modelNeedsUpdate',
        '{{model}} needs a {{cli}} update.',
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
    case 'updatedOnly':
      return t('components.native-chat.notices.cliUpdated', '{{cli}} updated.', words.values)
    case 'updatedSendMessage':
      return t(
        'components.native-chat.notices.cliUpdatedSendMessage',
        '{{cli}} updated. Send a message to continue.',
        words.values
      )
  }
}

/** A model the person's own Claude Code or Codex is too old for. */
export function NativeChatModelCliTooOldCard({
  tooOld,
  rowId
}: {
  tooOld: OwnCliTooOld
  /** The transcript row that reports the refusal. */
  rowId: string | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const { hostLabel, remoteHost } = useNativeChatOrcaStopView()
  const target = setup?.host
  const { agent } = tooOld
  // By the refusing agent: the chat may have switched to another since.
  const waiting = setup?.refusedModels?.waiting
  const refusal = waiting?.rowId === rowId ? waiting : undefined
  const view = useAgentCliUpdate(target, agent, refusal?.sessionId)
  useEffect(() => {
    if (target) {
      void appStoreActions.checkAgentCliUpdatesOnOpen(target, { agents: [agent] })
    }
  }, [target, agent])
  const { updated: installed, update, run } = modelCliUpdateState(tooOld, view)
  const landing = refusal?.shows === 'landing'
  const updated = installed && !landing
  const words = modelCliTooOldWords(tooOld, {
    updated,
    backgroundWork: setup?.backgroundWork,
    goesOn: refusal?.goesOn
  })
  if (update && !update.runnable && !landing) {
    const blocked = t(
      'components.native-chat.notices.modelUpdateBlocked',
      "Orca can't update it on {{host}}. Choose another model to continue.",
      { host: structuredAgentSessionHostPlace(remoteHost, hostLabel, t) }
    )
    return (
      <NativeChatNoticeCard
        tone="warning"
        words={`${modelCliTooOldText(words, t)} ${blocked}`}
        details={{ body: update.message ?? update.command, trail: null }}
      />
    )
  }
  return (
    <CliUpdateCard
      text={modelCliTooOldText(words, t)}
      updated={updated}
      update={
        landing
          ? { ...view, run: { phase: 'running' } }
          : update?.runnable
            ? { ...view, update, run }
            : null
      }
      goesOn={refusal !== undefined}
      sendAgain={refusal?.sendAgain}
    />
  )
}

function CliUpdateCard({
  text,
  updated,
  update,
  explained,
  goesOn = false,
  sendAgain
}: {
  text: string
  updated: boolean
  update: AgentCliUpdateView | null
  explained?: string
  /** The chat goes on in place, so its update is one more line of the conversation. */
  goesOn?: boolean
  sendAgain?: { run: () => void; busy: boolean } | null
}): React.JSX.Element {
  const t = useTranslate()
  if (updated && goesOn) {
    return sendAgain ? (
      <NativeChatNoticeCard
        tone="success"
        words={text}
        action={
          <Button type="button" size="toolbar" disabled={sendAgain.busy} onClick={sendAgain.run}>
            {t('components.native-chat.sharedHeld.sendAgain', 'Send again')}
          </Button>
        }
      />
    ) : (
      <NativeChatNoticeLine icon={CircleCheck}>{text}</NativeChatNoticeLine>
    )
  }
  const running = update?.run?.phase === 'running' || update?.run?.phase === 'queued'
  const failed = update?.run?.phase === 'failed'
  const button =
    update && !explained ? (
      <Button type="button" size="toolbar" disabled={running} onClick={() => void update.start()}>
        {running ? <LoadingSpinner className="size-3.5" /> : null}
        {running
          ? t('agentCliUpdate.updating', 'Updating…')
          : failed
            ? t('agentCliUpdate.tryAgain', 'Try again')
            : t('agentCliUpdate.update', 'Update')}
      </Button>
    ) : null
  return (
    <NativeChatNoticeCard
      tone={updated ? 'success' : 'warning'}
      words={text}
      recovery={
        explained ? (
          <p className="select-text text-chat-foreground-faint">{explained}</p>
        ) : button && failed ? (
          // Beside the words, the failure would push them onto a second line.
          <>
            {button}
            <Button
              type="button"
              variant="ghost-destructive"
              size="toolbar"
              onClick={() => update?.openFailure()}
            >
              {t('agentCliUpdate.failedChipLabel', 'Update failed: view error')}
            </Button>
          </>
        ) : null
      }
      action={failed ? null : button}
    />
  )
}
