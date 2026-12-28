import { useState } from 'react'
import { Plus, Trash } from 'lucide-react'
import { toast } from 'sonner'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AiReviewCustomReviewer } from '#shared/ai-review/ai-review-types'
import { DEFAULT_AI_REVIEW_PROMPT_TEMPLATE } from '#shared/ai-review/ai-review-prompt'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Textarea } from '../../ui/textarea'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { matchesSettingsSearch } from '../search/settings-search'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { getAiReviewSettingsSearchEntry } from './commit-message-ai-search'
import { errorMessage } from '#shared/errors/error-message'

// Literal syntax the user types, not prose to translate.
const PROMPT_PLACEHOLDERS = ['range', 'files', 'untracked', 'patch']
  .map((name) => `{{${name}}}`)
  .join(' ')
const CUSTOM_COMMAND_EXAMPLE = ['my-reviewer', '--json', '{prompt}'].join(' ')

type Props = {
  settings: GlobalSettings
}

type AiReviewSettingsValue = NonNullable<GlobalSettings['aiReview']>

// Module scope, so a remounted section still waits for the saves an earlier mount queued.
let saveQueue: Promise<unknown> = Promise.resolve()
// A save another settings write overtakes is persisted but never published to the store, so the
// next save starts from what the host acknowledged, unless the store has moved on since.
let acknowledged: {
  value: AiReviewSettingsValue
  stored: AiReviewSettingsValue | undefined
} | null = null

function latestAiReviewSettings(): AiReviewSettingsValue {
  const stored = useAppStore.getState().settings?.aiReview
  return acknowledged && stored === acknowledged.stored ? acknowledged.value : (stored ?? {})
}

// AiReviewCustomReviewerSchema's limits: the host drops a longer entry that Settings would still list.
const REVIEWER_ID_MAX = 64
const REVIEWER_LABEL_MAX = 64
const REVIEWER_COMMAND_MAX = 4_000

function reviewerId(label: string, taken: readonly AiReviewCustomReviewer[]): string {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'reviewer'
  let id = base.slice(0, REVIEWER_ID_MAX)
  for (let n = 2; taken.some((entry) => entry.id === id); n++) {
    const suffix = `-${n}`
    id = `${base.slice(0, REVIEWER_ID_MAX - suffix.length)}${suffix}`
  }
  return id
}

function AiReviewSettings({ settings }: Props): React.JSX.Element {
  const t = useTranslate()
  const saved = settings.aiReview ?? {}
  // Untouched, the field follows the saved prompt, so a blur never writes back a stale copy.
  const [synced, setSynced] = useState({
    from: saved.promptTemplate,
    text: saved.promptTemplate ?? ''
  })
  // A fresh object per keystroke, so a finished save clears only the edit it submitted.
  const [unsaved, setUnsaved] = useState<{ text: string } | null>(null)
  if (synced.from !== saved.promptTemplate) {
    setSynced({ from: saved.promptTemplate, text: saved.promptTemplate ?? '' })
  }
  const template = unsaved?.text ?? synced.text
  const [draft, setDraft] = useState({ label: '', command: '' })
  const [adding, setAdding] = useState(false)
  const custom = saved.customReviewers ?? []
  // Saves run one at a time, each built from the settings the previous one left, so quick edits
  // never undo each other. Only a prompt edit writes the prompt; a failed save is reported and the
  // typed values stay for a retry.
  const write = (
    change: (latest: AiReviewSettingsValue) => Partial<AiReviewSettingsValue>
  ): Promise<boolean> => {
    const run = saveQueue
      .then(() => {
        const latest = latestAiReviewSettings()
        const storedAtStart = useAppStore.getState().settings?.aiReview
        return appStoreActions.updateSettingsOrThrow(
          { aiReview: { ...latest, ...change(latest) } },
          (saved) => {
            // Another client's change that reached the store meanwhile is newer than this reply.
            const stored = useAppStore.getState().settings?.aiReview
            acknowledged = stored === storedAtStart ? { value: saved.aiReview ?? {}, stored } : null
          }
        )
      })
      .then(
        () => true,
        (error: unknown) => {
          toast.error(errorMessage(error))
          return false
        }
      )
    saveQueue = run
    return run
  }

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
          onChange={(event) => setUnsaved({ text: event.target.value })}
          onBlur={() => {
            if (unsaved === null) {
              return
            }
            const submitted = unsaved
            const text = submitted.text
            const promptTemplate = text.trim() ? text : undefined
            void write(() => ({ promptTemplate })).then((ok) => {
              if (ok) {
                setSynced((current) => ({ ...current, text }))
                setUnsaved((current) => (current === submitted ? null : current))
              }
            })
          }}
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
                void write((latest) => ({
                  customReviewers: (latest.customReviewers ?? []).filter(
                    (entry) => entry.id !== reviewer.id
                  )
                }))
              }
            >
              <Trash className="size-3" />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Input
            className="h-7 w-28"
            maxLength={REVIEWER_LABEL_MAX}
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
            maxLength={REVIEWER_COMMAND_MAX}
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
            disabled={adding || !draft.label.trim() || !draft.command.trim()}
            onClick={() => {
              const submitted = draft
              setAdding(true)
              const label = submitted.label.trim()
              // The typed reviewer stays in the fields until it is saved; a newer draft is never cleared.
              void write((latest) => {
                const listed = latest.customReviewers ?? []
                return {
                  customReviewers: [
                    ...listed,
                    { id: reviewerId(label, listed), label, command: submitted.command.trim() }
                  ]
                }
              }).then((ok) => {
                setAdding(false)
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

export function aiReviewSettingsSection(searchQuery: string, props: Props): React.ReactNode {
  const copy = getAiReviewSettingsSearchEntry()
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
