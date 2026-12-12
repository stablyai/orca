import { useState } from 'react'
import { Plus, Trash } from 'lucide-react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AiReviewCustomReviewer } from '../../../../../shared/ai-review/ai-review-types'
import { DEFAULT_AI_REVIEW_PROMPT_TEMPLATE } from '../../../../../shared/ai-review/ai-review-prompt'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Textarea } from '../../ui/textarea'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { matchesSettingsSearch } from '../search/settings-search'
import { useTranslate, type Translate } from '@/i18n/use-translate'

// Literal syntax the user types, not prose to translate.
const PROMPT_PLACEHOLDERS = ['range', 'files', 'untracked', 'patch']
  .map((name) => `{{${name}}}`)
  .join(' ')
const CUSTOM_COMMAND_EXAMPLE = ['my-reviewer', '--json', '{prompt}'].join(' ')

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

function reviewerId(label: string, taken: readonly AiReviewCustomReviewer[]): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'reviewer'
  let id = base
  for (let n = 2; taken.some((entry) => entry.id === id); n++) {
    id = `${base}-${n}`
  }
  return id
}

function AiReviewSettings({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const saved = settings.aiReview ?? {}
  const [template, setTemplate] = useState(saved.promptTemplate ?? '')
  const [draft, setDraft] = useState({ label: '', command: '' })
  const custom = saved.customReviewers ?? []
  // Every save carries the prompt as typed, so a save that follows a prompt edit cannot drop it.
  // A failed save is reported; the typed values stay for a retry.
  const write = (patch: Partial<NonNullable<GlobalSettings['aiReview']>>): Promise<boolean> =>
    Promise.resolve(
      updateSettings({
        aiReview: { ...saved, promptTemplate: template.trim() ? template : undefined, ...patch }
      })
    ).then(
      () => true,
      (error: unknown) => {
        toast.error(error instanceof Error ? error.message : String(error))
        return false
      }
    )

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="ai-review-prompt-template">
          {t('aiReview.settings.promptLabel', 'Review prompt')}
        </Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'aiReview.settings.promptHint',
            'Leave empty for the default. Reviewers must answer with the JSON findings list the default asks for. Placeholders:'
          )}{' '}
          <code>{PROMPT_PLACEHOLDERS}</code>
        </p>
        <Textarea
          id="ai-review-prompt-template"
          value={template}
          placeholder={DEFAULT_AI_REVIEW_PROMPT_TEMPLATE}
          rows={6}
          variant="code"
          onChange={(event) => setTemplate(event.target.value)}
          onBlur={() => void write({})}
        />
      </div>
      <div className="space-y-1.5">
        <Label>{t('aiReview.settings.customLabel', 'Custom reviewers')}</Label>
        <p className="text-xs text-muted-foreground">
          {t(
            'aiReview.settings.customHint',
            'A command run in the workspace on its own host. {prompt} marks the prompt argument; without it the prompt goes to stdin.'
          )}
        </p>
        {custom.map((reviewer) => (
          <div key={reviewer.id} className="flex items-center gap-2">
            <span className="w-28 shrink-0 truncate text-xs">{reviewer.label}</span>
            <code className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {reviewer.command}
            </code>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={t('aiReview.settings.removeReviewer', 'Remove {{label}}', {
                label: reviewer.label
              })}
              onClick={() =>
                void write({ customReviewers: custom.filter((entry) => entry.id !== reviewer.id) })
              }
            >
              <Trash className="size-3" />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Input
            className="h-7 w-28"
            value={draft.label}
            aria-label={t('aiReview.settings.namePlaceholder', 'Name')}
            placeholder={t('aiReview.settings.namePlaceholder', 'Name')}
            onChange={(event) => {
              const label = event.target.value
              setDraft((current) => ({ ...current, label }))
            }}
          />
          <Input
            className="h-7 min-w-0 flex-1"
            variant="code"
            value={draft.command}
            aria-label={t('aiReview.settings.commandLabel', 'Command')}
            placeholder={CUSTOM_COMMAND_EXAMPLE}
            onChange={(event) => {
              const command = event.target.value
              setDraft((current) => ({ ...current, command }))
            }}
          />
          <Button
            variant="outline"
            size="xs"
            disabled={!draft.label.trim() || !draft.command.trim()}
            onClick={() => {
              const submitted = draft
              const label = submitted.label.trim()
              // The typed reviewer stays in the fields until it is saved; a newer draft is never cleared.
              void write({
                customReviewers: [
                  ...custom,
                  { id: reviewerId(label, custom), label, command: submitted.command.trim() }
                ]
              }).then((ok) => {
                if (ok) {
                  setDraft((current) =>
                    current === submitted ? { label: '', command: '' } : current
                  )
                }
              })
            }}
          >
            <Plus />
            {t('aiReview.settings.add', 'Add')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function searchCopy(t: Translate): { title: string; description: string; keywords: string[] } {
  return {
    title: t('aiReview.settings.title', 'Review with AI'),
    description: t(
      'aiReview.settings.description',
      'Prompt and custom command reviewers for AI review passes on a workspace’s changes.'
    ),
    keywords: [
      t('aiReview.settings.keywordReview', 'review'),
      t('aiReview.settings.keywordReviewer', 'reviewer'),
      t('aiReview.settings.keywordPrompt', 'prompt'),
      t('aiReview.settings.keywordFindings', 'findings')
    ]
  }
}

export function aiReviewSettingsSection(
  searchQuery: string,
  props: Props,
  t: Translate
): React.ReactNode {
  const copy = searchCopy(t)
  if (!matchesSettingsSearch(searchQuery, copy)) {
    return null
  }
  return (
    <SearchableSetting
      key="ai-review"
      title={copy.title}
      description={copy.description}
      keywords={copy.keywords}
      className="space-y-2 py-3"
    >
      <AiReviewSettings {...props} />
    </SearchableSetting>
  )
}
