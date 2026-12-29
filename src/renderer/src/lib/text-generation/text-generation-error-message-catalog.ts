import { translate } from '@/i18n/i18n'
import {
  TEXT_GENERATION_FAILURE_COPY,
  type TextGenerationFailureCode
} from '../../../../shared/text-generation/text-generation-failure-copy'
import { AGENT_OUTPUT_ERROR_COPY } from './agent-output-error-copy'
import { DICTATION_CLEANUP_ERROR_COPY } from './dictation-cleanup-error-copy'
import { TEXT_ACTION_RECIPE_ERROR_COPY } from '../text-action-recipe-error-copy'

export type TextGenerationCopyValues = Record<string, string | number>

export const TEXT_GENERATION_ERROR_COPY: Record<
  TextGenerationFailureCode,
  (values: TextGenerationCopyValues) => string
> = {
  promptTooLargeForWindows: (values) =>
    translate(
      'sourceControl.textGeneration.errors.promptTooLargeForWindows',
      TEXT_GENERATION_FAILURE_COPY.promptTooLargeForWindows,
      values
    ),
  promptTooLargeForArgument: (values) =>
    translate(
      'sourceControl.textGeneration.errors.promptTooLargeForArgument',
      TEXT_GENERATION_FAILURE_COPY.promptTooLargeForArgument,
      values
    ),
  agentCouldNotStart: (values) =>
    translate(
      'sourceControl.textGeneration.errors.agentCouldNotStart',
      TEXT_GENERATION_FAILURE_COPY.agentCouldNotStart,
      values
    ),
  agentFailedToStart: (values) =>
    translate(
      'sourceControl.textGeneration.errors.agentFailedToStart',
      TEXT_GENERATION_FAILURE_COPY.agentFailedToStart,
      values
    ),
  agentBinaryNotFound: (values) =>
    translate(
      'sourceControl.textGeneration.errors.agentBinaryNotFound',
      TEXT_GENERATION_FAILURE_COPY.agentBinaryNotFound,
      values
    ),
  timedOut: (values) =>
    translate(
      'sourceControl.textGeneration.errors.timedOut',
      TEXT_GENERATION_FAILURE_COPY.timedOut,
      values
    ),
  outputTooLarge: (values) =>
    translate(
      'sourceControl.textGeneration.errors.outputTooLarge',
      TEXT_GENERATION_FAILURE_COPY.outputTooLarge,
      values
    ),
  windowsBatchUnsafeArguments: (values) =>
    translate(
      'sourceControl.textGeneration.errors.windowsBatchUnsafeArguments',
      TEXT_GENERATION_FAILURE_COPY.windowsBatchUnsafeArguments,
      values
    ),
  cliTerminated: (values) =>
    translate(
      'sourceControl.textGeneration.errors.cliTerminated',
      TEXT_GENERATION_FAILURE_COPY.cliTerminated,
      values
    ),
  cliTerminatedWithDetail: (values) =>
    translate(
      'sourceControl.textGeneration.errors.cliTerminatedWithDetail',
      TEXT_GENERATION_FAILURE_COPY.cliTerminatedWithDetail,
      values
    ),
  cliFailed: (values) =>
    translate(
      'sourceControl.textGeneration.errors.cliFailed',
      TEXT_GENERATION_FAILURE_COPY.cliFailed,
      values
    ),
  cliFailedWithDetail: (values) =>
    translate(
      'sourceControl.textGeneration.errors.cliFailedWithDetail',
      TEXT_GENERATION_FAILURE_COPY.cliFailedWithDetail,
      values
    ),
  agentReportedError: (values) =>
    translate(
      'sourceControl.textGeneration.errors.agentReportedError',
      TEXT_GENERATION_FAILURE_COPY.agentReportedError,
      values
    ),
  emptyCommitMessage: (values) =>
    translate(
      'sourceControl.textGeneration.errors.emptyCommitMessage',
      TEXT_GENERATION_FAILURE_COPY.emptyCommitMessage,
      values
    ),
  emptyCommitMessageWithDetail: (values) =>
    translate(
      'sourceControl.textGeneration.errors.emptyCommitMessageWithDetail',
      TEXT_GENERATION_FAILURE_COPY.emptyCommitMessageWithDetail,
      values
    ),
  emptyPullRequestDetails: (values) =>
    translate(
      'sourceControl.textGeneration.errors.emptyPullRequestDetails',
      TEXT_GENERATION_FAILURE_COPY.emptyPullRequestDetails,
      values
    ),
  emptyPullRequestDetailsWithDetail: (values) =>
    translate(
      'sourceControl.textGeneration.errors.emptyPullRequestDetailsWithDetail',
      TEXT_GENERATION_FAILURE_COPY.emptyPullRequestDetailsWithDetail,
      values
    ),
  emptyJiraSummary: (values) =>
    translate(
      'sourceControl.textGeneration.errors.emptyJiraSummary',
      TEXT_GENERATION_FAILURE_COPY.emptyJiraSummary,
      values
    ),
  emptyJiraSummaryWithDetail: (values) =>
    translate(
      'sourceControl.textGeneration.errors.emptyJiraSummaryWithDetail',
      TEXT_GENERATION_FAILURE_COPY.emptyJiraSummaryWithDetail,
      values
    ),
  agentAccountPrepareFailed: (values) =>
    translate(
      'sourceControl.textGeneration.errors.agentAccountPrepareFailed',
      TEXT_GENERATION_FAILURE_COPY.agentAccountPrepareFailed,
      values
    ),
  branchNameEmptyAfterSanitization: (values) =>
    translate(
      'sourceControl.textGeneration.errors.branchNameEmptyAfterSanitization',
      TEXT_GENERATION_FAILURE_COPY.branchNameEmptyAfterSanitization,
      values
    ),
  dictationReturnedNoText: (values) =>
    translate(
      'sourceControl.textGeneration.errors.dictationReturnedNoText',
      TEXT_GENERATION_FAILURE_COPY.dictationReturnedNoText,
      values
    ),
  commitMessageUnparseable: (values) =>
    translate(
      'sourceControl.textGeneration.errors.commitMessageUnparseable',
      TEXT_GENERATION_FAILURE_COPY.commitMessageUnparseable,
      values
    ),
  pullRequestDetailsUnparseable: (values) =>
    translate(
      'sourceControl.textGeneration.errors.pullRequestDetailsUnparseable',
      TEXT_GENERATION_FAILURE_COPY.pullRequestDetailsUnparseable,
      values
    ),
  jiraSummaryEmptyAfterSanitization: (values) =>
    translate(
      'sourceControl.textGeneration.errors.jiraSummaryEmptyAfterSanitization',
      TEXT_GENERATION_FAILURE_COPY.jiraSummaryEmptyAfterSanitization,
      values
    ),
  jiraDescriptionRequired: (values) =>
    translate(
      'sourceControl.textGeneration.errors.jiraDescriptionRequired',
      TEXT_GENERATION_FAILURE_COPY.jiraDescriptionRequired,
      values
    ),
  jiraAccountDisconnected: (values) =>
    translate(
      'sourceControl.textGeneration.errors.jiraAccountDisconnected',
      TEXT_GENERATION_FAILURE_COPY.jiraAccountDisconnected,
      values
    ),
  jiraSummaryBusyInOtherDraft: (values) =>
    translate(
      'sourceControl.textGeneration.errors.jiraSummaryBusyInOtherDraft',
      TEXT_GENERATION_FAILURE_COPY.jiraSummaryBusyInOtherDraft,
      values
    ),
  stagedChangesReadFailed: (values) =>
    translate(
      'sourceControl.textGeneration.errors.stagedChangesReadFailed',
      TEXT_GENERATION_FAILURE_COPY.stagedChangesReadFailed,
      values
    ),
  stagedChangesChanged: (values) =>
    translate(
      'sourceControl.textGeneration.errors.stagedChangesChanged',
      TEXT_GENERATION_FAILURE_COPY.stagedChangesChanged,
      values
    ),
  noStagedChanges: (values) =>
    translate(
      'sourceControl.textGeneration.errors.noStagedChanges',
      TEXT_GENERATION_FAILURE_COPY.noStagedChanges,
      values
    ),
  noBranchChanges: (values) =>
    translate(
      'sourceControl.textGeneration.errors.noBranchChanges',
      TEXT_GENERATION_FAILURE_COPY.noBranchChanges,
      values
    ),
  noModelForAgent: (values) =>
    translate(
      'sourceControl.textGeneration.errors.noModelForAgent',
      TEXT_GENERATION_FAILURE_COPY.noModelForAgent,
      values
    ),
  planCustomCommandEmpty: (values) =>
    translate(
      'sourceControl.textGeneration.errors.planCustomCommandEmpty',
      TEXT_GENERATION_FAILURE_COPY.planCustomCommandEmpty,
      values
    ),
  planAgentUnsupported: (values) =>
    translate(
      'sourceControl.textGeneration.errors.planAgentUnsupported',
      TEXT_GENERATION_FAILURE_COPY.planAgentUnsupported,
      values
    ),
  planModelUnavailable: (values) =>
    translate(
      'sourceControl.textGeneration.errors.planModelUnavailable',
      TEXT_GENERATION_FAILURE_COPY.planModelUnavailable,
      values
    ),
  planModelWithoutThinking: (values) =>
    translate(
      'sourceControl.textGeneration.errors.planModelWithoutThinking',
      TEXT_GENERATION_FAILURE_COPY.planModelWithoutThinking,
      values
    ),
  planThinkingLevelInvalid: (values) =>
    translate(
      'sourceControl.textGeneration.errors.planThinkingLevelInvalid',
      TEXT_GENERATION_FAILURE_COPY.planThinkingLevelInvalid,
      values
    ),
  ...TEXT_ACTION_RECIPE_ERROR_COPY,
  ...AGENT_OUTPUT_ERROR_COPY,
  ...DICTATION_CLEANUP_ERROR_COPY
}
