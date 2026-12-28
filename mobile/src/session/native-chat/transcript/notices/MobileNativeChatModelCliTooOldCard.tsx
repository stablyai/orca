import {
  modelCliTooOldWords,
  modelCliUpdateState,
  type OwnCliTooOld
} from '../../../../../../src/shared/agent-session/failures/agent-session-model-failure-words'
import { agentCliUpdateBusy } from '../../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import {
  runHostAgentCliUpdate,
  useHostAgentCliUpdates
} from '../../../../host-screen/identity/updates/host-agent-cli-updates'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { triggerError } from '../../../../platform/haptics/haptics'
import {
  useModelCliAnswer,
  useOwnModelCli
} from '../../input/session-options/use-mobile-model-cli-update'
import { MobileNativeChatCliUpdateCard } from './MobileNativeChatHostStatusRow'
import type { MobileNativeChatNoticeView } from './mobile-native-chat-notice-context'

function modelCliTooOldText(words: ReturnType<typeof modelCliTooOldWords>, t: Translate): string {
  switch (words.copy) {
    case 'requiresVersion':
      return t(
        'chat.notice.modelRequiresCliVersion',
        '{{model}} requires {{cli}} {{minVersion}} or later.',
        words.values
      )
    case 'requiresNewer':
      return t(
        'chat.notice.modelRequiresNewerCli',
        '{{model}} requires a newer {{cli}}.',
        words.values
      )
    case 'updated':
      return t('chat.notice.cliUpdatedSendAgain', '{{cli}} updated. Send again.', words.values)
    case 'updatedNewChat':
      return t(
        'chat.notice.cliUpdatedNewChat',
        '{{cli}} updated. Start a new chat to use the new version.',
        words.values
      )
  }
}

/** A model the person's own Claude Code or Codex is too old for. */
export function MobileNativeChatModelCliTooOldCard({
  tooOld,
  names,
  fontScale,
  onLongPress
}: {
  tooOld: OwnCliTooOld
  names: MobileNativeChatNoticeView
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const { agent } = tooOld
  // By the refusing agent: the chat may have switched to another since.
  const own = useOwnModelCli(agent, true, names.modelCli)
  const { cli, client, runKey } = own
  const host = useHostAgentCliUpdates(cli && runKey)
  const hostRun = host.runs[agent] ?? null
  const busy = agentCliUpdateBusy({ run: hostRun })
  const { answer, refused, confirmed } = useModelCliAnswer(own, busy)
  const { updated, update, run } = modelCliUpdateState(tooOld, {
    update: (refused && !busy ? null : answer?.offer) ?? null,
    installedVersion: answer?.installed,
    run: hostRun
  })
  const offered = update?.runnable ? update : null
  // The update landed; the version it left is still being read.
  const settling = !hostRun && host.updated?.[agent] === true && !confirmed && own.online
  return (
    <MobileNativeChatCliUpdateCard
      text={modelCliTooOldText(
        modelCliTooOldWords(tooOld, { updated, backgroundWork: names.backgroundWork }),
        t
      )}
      updated={updated}
      explained={update?.message}
      run={settling ? { phase: 'running' } : run}
      start={
        offered && {
          disabled: !confirmed,
          onPress: () => {
            if (client && confirmed) {
              void runHostAgentCliUpdate(runKey, client, agent, offered).then((failed) => {
                if (failed) {
                  triggerError()
                }
              })
            }
          }
        }
      }
      fontScale={fontScale}
      onLongPress={onLongPress}
    />
  )
}
