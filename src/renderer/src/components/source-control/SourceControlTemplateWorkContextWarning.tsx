import type React from 'react'
import { TriangleAlert } from 'lucide-react'
import type { AiActionId } from '#shared/source-control/ai/recipes/source-control-ai-actions'
import {
  isSourceControlTextActionId,
  missingWorkContextFailureCode,
  type MissingWorkContextFailureCode
} from '#shared/source-control/ai/recipes/source-control-ai-template-work-context'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { textGenerationCopyText } from '@/lib/text-generation/text-generation-error-copy'

export function getTemplateWorkContextWarningCode(
  actionId: AiActionId,
  template: string
): MissingWorkContextFailureCode | null {
  if (!isSourceControlTextActionId(actionId) || !template.trim()) {
    return null
  }
  return missingWorkContextFailureCode(actionId, template)
}

export function SourceControlTemplateWorkContextWarning({
  id,
  code
}: {
  id: string
  code: MissingWorkContextFailureCode | null
}): React.JSX.Element | null {
  useUiLanguageRevision()
  if (!code) {
    return null
  }
  return (
    <p id={id} role="alert" className="flex items-start gap-1 text-2xs text-destructive">
      <TriangleAlert className="mt-px size-3 shrink-0" aria-hidden="true" />
      <span>{textGenerationCopyText(code)}</span>
    </p>
  )
}
