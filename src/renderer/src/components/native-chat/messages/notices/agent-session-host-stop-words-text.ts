import { translate } from '@/i18n/i18n'
import {
  AGENT_SESSION_FAILURE_COPY as COPY,
  type AgentSessionFailureCopyId,
  type AgentSessionFailureCopyValues
} from '../../../../../../shared/agent-session/failures/agent-session-failure-copy'

export const HOST_STOP_PIECES = {
  hostFault: () => translate('components.native-chat.failureWords.hostFault', COPY.hostFault),
  hostFaultTryAgain: () =>
    translate('components.native-chat.failureWords.hostFaultTryAgain', COPY.hostFaultTryAgain),
  hostDiskFull: (values) =>
    translate('components.native-chat.failureWords.hostDiskFull', COPY.hostDiskFull, values),
  freeDiskSpace: () =>
    translate('components.native-chat.writeNotice.freeDiskSpace', COPY.freeDiskSpace),
  hostStopped: (values) =>
    translate('components.native-chat.failureWords.hostStopped', COPY.hostStopped, values)
} satisfies Partial<
  Record<AgentSessionFailureCopyId, (values: AgentSessionFailureCopyValues) => string>
>
