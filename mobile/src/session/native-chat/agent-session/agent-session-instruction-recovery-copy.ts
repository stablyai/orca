import {
  AGENT_SESSION_FAILURE_COPY,
  type AgentSessionFailureCopyValues
} from '../../../../../src/shared/agent-session/failures/agent-session-failure-copy'
import type { Translate } from '../../../i18n/mobile-i18n'

export function instructionRecoveryCopy(t: Translate) {
  return {
    instructionNotSent: (values) =>
      t(
        'session.failure.instructionNotSent',
        AGENT_SESSION_FAILURE_COPY.instructionNotSent,
        values
      ),
    instructionPending: (values) =>
      t(
        'session.failure.instructionPending',
        AGENT_SESSION_FAILURE_COPY.instructionPending,
        values
      ),
    instructionCommit: (values) =>
      t('session.failure.instructionCommit', AGENT_SESSION_FAILURE_COPY.instructionCommit, values),
    instructionUpdate: (values) =>
      t('session.failure.instructionUpdate', AGENT_SESSION_FAILURE_COPY.instructionUpdate, values),
    instructionUnknown: (values) =>
      t('session.failure.instructionUnknown', AGENT_SESSION_FAILURE_COPY.instructionUnknown, values)
  } satisfies Partial<
    Record<
      | 'instructionNotSent'
      | 'instructionPending'
      | 'instructionCommit'
      | 'instructionUpdate'
      | 'instructionUnknown',
      (values: AgentSessionFailureCopyValues) => string
    >
  >
}
