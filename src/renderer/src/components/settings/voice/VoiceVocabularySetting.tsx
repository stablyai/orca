import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Plus, X } from 'lucide-react'
import type { VoiceSettings } from '../../../../../shared/speech/speech-types'
import {
  MAX_DICTATION_TERMS,
  MAX_DICTATION_TERM_LENGTH,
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
  ): Promise<boolean> => {
    const write = { repoId, hostId, terms: next }
    setPending(write)
    const saved = await updateRepo(repoId, { dictationTerms: next }, { hostId })
    if (!saved) {
      toast.error(
        t(
          'components.settings.voice.vocabulary.repoSaveFailed',
          "Couldn't save the repo's terms. The host running this repo may need an Orca update."
        )
      )
    }
    setPending((current) => (current === write ? null : current))
    return saved
  }

  const saveTerms = async (next: DictationTerm[]): Promise<boolean> => {
    if (scope === 'repo' && repo) {
      return saveRepoTerms(repo.id, getRepoExecutionHostId(repo), next)
    }
    onUpdateVoiceSettings({ dictationTerms: next })
    return true
  }

  return (
    <div className="space-y-3">
      <SettingsSubsectionHeader
        title={t('components.settings.voice.vocabulary.title', 'Vocabulary')}
        description={t(
          'components.settings.voice.vocabulary.description',
          'Add names and technical terms. Include common mishearings to improve spelling.'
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
            onChange={setScope}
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
              onRemove={() => void saveTerms(terms.filter((entry) => entry.term !== chip.term))}
            />
          ))}
        </ul>
      ) : null}
      <VocabularyAddRow
        target={scope === 'repo' && repo ? `${getRepoExecutionHostId(repo)}:${repo.id}` : scope}
        full={terms.length >= MAX_DICTATION_TERMS}
        onAdd={async (entry) => {
          // A term already keys its own spelling, so a bare one needs no second entry.
          const exists = terms.some(
            (other) =>
              other.term === entry.term && (!entry.heardAs || other.heardAs === entry.heardAs)
          )
          return exists || saveTerms([...terms, entry])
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

const NO_DRAFT = { term: '', heardAs: '' }

function VocabularyAddRow({
  target,
  full,
  onAdd
}: {
  /** Whose list an added term joins. */
  target: string
  full: boolean
  /** Resolves false when the term was not saved. */
  onAdd: (entry: DictationTerm) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState(NO_DRAFT)
  const { term, heardAs } = draft
  const currentTarget = useRef(target)
  useEffect(() => {
    currentTarget.current = target
  }, [target])
  const canAdd = !full && term.trim() !== ''

  const add = async (): Promise<void> => {
    if (!canAdd) {
      return
    }
    setDraft(NO_DRAFT)
    const saved = await onAdd({
      term: term.trim(),
      ...(heardAs.trim() ? { heardAs: heardAs.trim() } : {})
    })
    if (!saved && currentTarget.current === target) {
      // Hand the words back, unless the next term is being typed already.
      setDraft((current) => (current.term || current.heardAs ? current : draft))
    }
  }
  const addOnEnter = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void add()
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
        onChange={(event) => setDraft({ term: event.target.value, heardAs })}
        onKeyDown={addOnEnter}
      />
      <Input
        className="h-8 min-w-36 flex-1"
        value={heardAs}
        maxLength={MAX_DICTATION_TERM_LENGTH}
        placeholder={t('components.settings.voice.vocabulary.heardAs', 'Heard as (optional)')}
        aria-label={t('components.settings.voice.vocabulary.heardAsLabel', 'Heard as')}
        onChange={(event) => setDraft({ term, heardAs: event.target.value })}
        onKeyDown={addOnEnter}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!canAdd}
        onClick={() => void add()}
      >
        <Plus className="size-3.5" />
        {t('components.settings.voice.vocabulary.add', 'Add')}
      </Button>
    </div>
  )
}
