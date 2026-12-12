import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Plus, X } from 'lucide-react'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import {
  MAX_DICTATION_TERMS,
  MAX_DICTATION_TERM_LENGTH,
  addDictationAliases,
  type DictationTerm
} from '../../../../../shared/speech/dictation/dictation-dictionary'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import {
  SettingsSegmentedControl,
  SettingsSubsectionHeader
} from '../form-controls/SettingsFormControls'
import { appStoreActions } from '@/store/actions'

type VocabularyScope = 'personal' | 'repo'

type VoiceVocabularySettingProps = {
  voiceSettings: VoiceSettings
  onUpdateVoiceSettings: (updates: Partial<VoiceSettings>) => void
}

const NO_TERMS: readonly DictationTerm[] = []

export function VoiceVocabularySetting({
  voiceSettings,
  onUpdateVoiceSettings
}: VoiceVocabularySettingProps): React.JSX.Element {
  const t = useTranslate()
  // The repo you're working in; a folder workspace has none, so only personal terms show.
  const repo = useAppStore((s) => selectRepoByIdForActiveWorkspace(s, s.activeRepoId))
  const updateRepo = appStoreActions.updateRepo
  const [chosenScope, setScope] = useState<VocabularyScope>('personal')
  const [addError, setAddError] = useState<string | null>(null)
  // A repo write is a round trip (RPC for a remote host); the next edit builds on it, not on the stored list.
  const [pending, setPending] = useState<{
    repoId: string
    hostId: ExecutionHostId
    terms: DictationTerm[]
  } | null>(null)
  const scope = repo ? chosenScope : 'personal'
  const personalTerms = voiceSettings.dictationTerms ?? NO_TERMS
  const repoTerms =
    pending && repo && pending.repoId === repo.id && pending.hostId === getRepoExecutionHostId(repo)
      ? pending.terms
      : (repo?.dictationTerms ?? NO_TERMS)
  const terms = scope === 'repo' ? repoTerms : personalTerms

  const saveRepoTerms = async (
    repoId: string,
    hostId: ExecutionHostId,
    next: DictationTerm[]
  ): Promise<void> => {
    const write = { repoId, hostId, terms: next }
    setPending(write)
    if (!(await updateRepo(repoId, { dictationTerms: next }, { hostId }))) {
      toast.error(
        t(
          'components.settings.voice.vocabulary.repoSaveFailed',
          "Couldn't save the repo's terms. The host running this repo may need an Orca update."
        )
      )
    }
    setPending((current) => (current === write ? null : current))
  }

  const saveTerms = (next: DictationTerm[]): void => {
    setAddError(null)
    if (scope === 'repo' && repo) {
      void saveRepoTerms(repo.id, getRepoExecutionHostId(repo), next)
    } else {
      onUpdateVoiceSettings({ dictationTerms: next })
    }
  }

  return (
    <div className="space-y-3">
      <SettingsSubsectionHeader
        title={t('components.settings.voice.vocabulary.title', 'Vocabulary')}
        description={t(
          'components.settings.voice.vocabulary.description',
          'Names and code terms to spell your way. Add what the model mishears it as, if it keeps getting it wrong.'
        )}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          {scope === 'repo' && repo
            ? t(
                'components.settings.voice.vocabulary.repoScope',
                'Only used while you dictate in {{repo}}.',
                { repo: repo.displayName }
              )
            : t('components.settings.voice.vocabulary.personalScope', 'Used in every repo.')}
        </p>
        {repo ? (
          <SettingsSegmentedControl
            size="sm"
            value={scope}
            onChange={(nextScope) => {
              setScope(nextScope)
              setAddError(null)
            }}
            ariaLabel={t('components.settings.voice.vocabulary.scope', 'Terms for')}
            options={[
              {
                value: 'personal',
                label: t('components.settings.voice.vocabulary.personal', 'Personal · {{total}}', {
                  total: chipsBySpelling(personalTerms).length
                })
              },
              {
                value: 'repo',
                label: t('components.settings.voice.vocabulary.repo', '{{repo}} · {{total}}', {
                  repo: repo.displayName,
                  total: chipsBySpelling(repoTerms).length
                })
              }
            ]}
          />
        ) : null}
      </div>
      {terms.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {chipsBySpelling(terms).map((chip) => (
            <VocabularyChip
              key={chip.term}
              chip={chip}
              onRemove={() => saveTerms(terms.filter((entry) => entry.term !== chip.term))}
            />
          ))}
        </ul>
      ) : null}
      <VocabularyAddRow
        full={terms.length >= MAX_DICTATION_TERMS}
        error={addError}
        onEdit={() => {
          if (addError) {
            setAddError(null)
          }
        }}
        onAdd={(term, heardAs) => {
          const result = addDictationAliases(terms, term, heardAs)
          if (result.status === 'alias_too_long') {
            setAddError(
              t(
                'components.settings.voice.vocabulary.aliasTooLong',
                'Each alias must be {{max}} characters or fewer.',
                { max: result.maxLength }
              )
            )
            return false
          }
          if (result.status === 'limit_exceeded') {
            setAddError(
              t(
                'components.settings.voice.vocabulary.limitExceeded',
                'Exceeds the {{max}}-entry vocabulary limit ({{remaining}} remaining).',
                { max: result.maxTerms, remaining: result.remaining }
              )
            )
            return false
          }
          setAddError(null)
          if (result.status === 'added') {
            saveTerms(result.terms)
          }
          return true
        }}
      />
    </div>
  )
}

type VocabularyChipModel = { term: string; aliases: string[] }

// One chip per spelling: the stored list keeps one entry per "heard as".
function chipsBySpelling(terms: readonly DictationTerm[]): VocabularyChipModel[] {
  const chips = new Map<string, VocabularyChipModel>()
  for (const { term, heardAs } of terms) {
    const chip = chips.get(term) ?? { term, aliases: [] }
    if (heardAs) {
      chip.aliases.push(heardAs)
    }
    chips.set(term, chip)
  }
  return [...chips.values()]
}

function VocabularyChip({
  chip,
  onRemove
}: {
  chip: VocabularyChipModel
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <li className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background py-0.5 pr-1 pl-2.5 text-xs">
      <span>{chip.term}</span>
      {chip.aliases.length > 0 ? (
        <span className="text-muted-foreground">
          {t('components.settings.voice.vocabulary.heardAsChip', '← {{heardAs}}', {
            heardAs: chip.aliases.join(', ')
          })}
        </span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="icon-xs-round"
        className="size-4.5"
        aria-label={t('components.settings.voice.vocabulary.remove', 'Remove {{term}}', {
          term: chip.term
        })}
        onClick={onRemove}
      >
        <X />
      </Button>
    </li>
  )
}

function VocabularyAddRow({
  full,
  error,
  onEdit,
  onAdd
}: {
  full: boolean
  error: string | null
  onEdit: () => void
  onAdd: (term: string, heardAs: string) => boolean
}): React.JSX.Element {
  const t = useTranslate()
  const aliasHelpId = useId()
  const aliasErrorId = useId()
  const [term, setTerm] = useState('')
  const [heardAs, setHeardAs] = useState('')
  const canAdd = !full && term.trim() !== ''

  const add = (): void => {
    if (!canAdd) {
      return
    }
    if (onAdd(term, heardAs)) {
      setTerm('')
      setHeardAs('')
    }
  }
  const addOnEnter = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      add()
    }
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Input
        className="h-8 min-w-36 flex-1"
        value={term}
        maxLength={MAX_DICTATION_TERM_LENGTH}
        placeholder={t('components.settings.voice.vocabulary.term', 'Word or phrase')}
        aria-label={t('components.settings.voice.vocabulary.term', 'Word or phrase')}
        onChange={(event) => {
          setTerm(event.target.value)
          onEdit()
        }}
        onKeyDown={addOnEnter}
      />
      <Input
        className="h-8 min-w-36 flex-1"
        value={heardAs}
        placeholder={t('components.settings.voice.vocabulary.heardAs', 'Heard as (optional)')}
        aria-label={t('components.settings.voice.vocabulary.heardAsLabel', 'Heard as')}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${aliasHelpId} ${aliasErrorId}` : aliasHelpId}
        onChange={(event) => {
          setHeardAs(event.target.value)
          onEdit()
        }}
        onKeyDown={addOnEnter}
        onPaste={(event) => {
          const pasted = event.clipboardData.getData('text')
          if (/[\r\n]/.test(pasted)) {
            event.preventDefault()
            const input = event.currentTarget
            const start = input.selectionStart ?? input.value.length
            const end = input.selectionEnd ?? start
            input.setRangeText(pasted.replace(/\r\n|[\r\n]/g, ', '), start, end, 'end')
            setHeardAs(input.value)
            onEdit()
          }
        }}
      />
      <Button type="button" variant="outline" size="sm" disabled={!canAdd} onClick={add}>
        <Plus className="size-3.5" />
        {t('components.settings.voice.vocabulary.add', 'Add')}
      </Button>
      <p id={aliasHelpId} className="w-full text-xs text-muted-foreground">
        {t(
          'components.settings.voice.vocabulary.heardAsHelp',
          'Separate aliases with commas, or paste one per line.'
        )}
      </p>
      {error ? (
        <p id={aliasErrorId} className="w-full text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}
