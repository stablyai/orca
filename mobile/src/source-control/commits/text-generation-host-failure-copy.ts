import type { TextGenerationFailureCode } from '../../../../src/shared/text-generation/text-generation-failure-copy'
import { translate } from '../../i18n/mobile-i18n'

// Merged into the text-generation copy table, which is at its size budget.
export const TEXT_GENERATION_HOST_FAILURE_COPY = {
  agentAccountPrepareFailed: (values) =>
    translate(
      'sourceControl.textGenerationFailure.agentAccountPrepareFailed',
      'Failed to prepare the selected agent account for commit message generation.',
      values
    ),
  branchNameEmptyAfterSanitization: (values) =>
    translate(
      'sourceControl.textGenerationFailure.branchNameEmptyAfterSanitization',
      'Generated branch name was empty after sanitization.',
      values
    ),
  dictationReturnedNoText: (values) =>
    translate(
      'sourceControl.textGenerationFailure.dictationReturnedNoText',
      '{{agent}} returned no text.',
      values
    )
} satisfies Partial<
  Record<TextGenerationFailureCode, (values: Record<string, string | number>) => string>
>
