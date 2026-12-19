import { useState } from 'react'
import { PopoverContent } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import { copyJiraTextToClipboard } from '../issue-workspace/jira-issue-workspace-actions'
import {
  getJiraPromptTemplates,
  loadCustomJiraPromptTemplate,
  renderJiraPromptTemplate,
  saveCustomJiraPromptTemplate
} from './jira-prompt-templates'

export function JiraPromptTemplatePopover({
  issue,
  loading,
  otherPrompt,
  onOtherPromptChange,
  onClose,
  onCloseAutoFocus
}: {
  issue: JiraIssue
  loading: boolean
  otherPrompt: string
  onOtherPromptChange: (otherPrompt: string) => void
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}): React.JSX.Element {
  const t = useTranslate()
  const templates = getJiraPromptTemplates(t)
  const [selectedId, setSelectedId] = useState('implementation')
  const [customTemplate, setCustomTemplate] = useState(loadCustomJiraPromptTemplate)
  const [copying, setCopying] = useState(false)
  const template =
    selectedId === 'custom'
      ? customTemplate
      : (templates.find((candidate) => candidate.id === selectedId)?.text ?? templates[0].text)
  const prompt = renderJiraPromptTemplate(template, issue, otherPrompt)
  return (
    <PopoverContent
      align="end"
      className="w-[32rem] max-w-[calc(100vw-2rem)]"
      aria-label={t('jira.prompt.dialogTitle', 'Copy prompt from template')}
      onClick={(event) => event.stopPropagation()}
      onEscapeKeyDown={() => onOtherPromptChange('')}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <div className="max-h-[calc(100vh-4rem)] overflow-y-auto scrollbar-sleek p-4">
        <div className="mb-4 space-y-1">
          <h3 className="text-sm font-medium">
            {t('jira.prompt.dialogTitle', 'Copy prompt from template')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {issue.key} · {issue.title}
          </p>
        </div>
        <div className="space-y-3">
          <div className="space-y-2">
            <Label htmlFor="jira-prompt-template">{t('jira.prompt.template', 'Template')}</Label>
            <Select value={selectedId} onValueChange={setSelectedId}>
              <SelectTrigger id="jira-prompt-template">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {templates.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </SelectItem>
                ))}
                <SelectItem value="custom">{t('jira.prompt.custom', 'Custom template')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {selectedId === 'custom' ? (
            <div className="space-y-2">
              <Label htmlFor="jira-custom-template">
                {t('jira.prompt.templateText', 'Template text')}
              </Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  'jira.prompt.variables',
                  'Use $jira-issue for the issue context and $other-prompt for your additional instructions. Saved on this device.'
                )}
              </p>
              <Textarea
                id="jira-custom-template"
                value={customTemplate}
                onChange={(event) => {
                  setCustomTemplate(event.target.value)
                  saveCustomJiraPromptTemplate(event.target.value)
                }}
              />
            </div>
          ) : null}
          <div className="space-y-2">
            <Label htmlFor="jira-other-prompt">
              {t('jira.prompt.other', 'Additional instructions (optional)')}
            </Label>
            <Textarea
              id="jira-other-prompt"
              value={otherPrompt}
              onChange={(event) => onOtherPromptChange(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="jira-prompt-preview">{t('jira.prompt.preview', 'Preview')}</Label>
            <Textarea id="jira-prompt-preview" readOnly value={prompt} className="h-40" />
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel', 'Cancel')}
          </Button>
          <Button
            disabled={copying || (loading && template.includes('$jira-issue')) || !prompt}
            onClick={async () => {
              setCopying(true)
              const copied = await copyJiraTextToClipboard(prompt, 'prompt')
              setCopying(false)
              if (copied) {
                onClose()
              }
            }}
          >
            {t('auto.components.JiraIssueWorkspace.0cc62bd690', 'Copy prompt')}
          </Button>
        </div>
      </div>
    </PopoverContent>
  )
}
