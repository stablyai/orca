import { useId, useState } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import { BranchPrefixFeedback } from '../../source-control/BranchPrefixFeedback'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { RepoSettingsDraftInput } from '../RepositorySettingsDraftInput'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'

export function ProjectBranchPrefixSetting({
  repo,
  search,
  updateRepo,
  forceVisible
}: {
  repo: Repo
  search: SettingsSearchEntry
  updateRepo: (repoId: string, updates: Pick<Repo, 'branchPrefix'>) => void | Promise<boolean>
  forceVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const selectId = useId()
  const saved = repo.branchPrefix ?? null
  // Custom saves nothing until a prefix is typed, so an empty box never means "None".
  const [choosingRepoId, setChoosingRepoId] = useState<string | null>(null)
  const [draft, setDraft] = useState({ repoId: repo.id, text: saved ?? '' })
  const mode = saved || choosingRepoId === repo.id ? 'custom' : saved === '' ? 'none' : 'global'
  const text = draft.repoId === repo.id ? draft.text : (saved ?? '')
  return (
    <SearchableSetting
      title={search.title}
      description={search.description}
      keywords={search.keywords}
      className="space-y-2 py-3"
      forceVisible={forceVisible}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 grow basis-40 space-y-1">
          <Label htmlFor={selectId}>{search.title}</Label>
          <p className="text-xs text-muted-foreground">{search.description}</p>
        </div>
        <Select
          value={mode}
          onValueChange={(value) => {
            setDraft({ repoId: repo.id, text: '' })
            setChoosingRepoId(value === 'custom' ? repo.id : null)
            if (value !== 'custom') {
              void updateRepo(repo.id, { branchPrefix: value === 'none' ? '' : null })
            }
          }}
        >
          <SelectTrigger id={selectId} size="sm" className="min-w-[132px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="global">
              {t('auto.components.settings.RepositoryPane.useGlobal', 'Use global')}
            </SelectItem>
            <SelectItem value="custom">
              {t('auto.components.settings.GitPane.1f32ba27a6', 'Custom')}
            </SelectItem>
            <SelectItem value="none">
              {t('auto.components.settings.GitPane.3d172725cc', 'None')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>
      {mode === 'custom' ? (
        <>
          <RepoSettingsDraftInput
            repoId={repo.id}
            storeValue={saved ?? ''}
            aria-label={search.title}
            placeholder={t('auto.components.settings.GitPane.b559bf9899', 'e.g. feature')}
            onTextChange={(next) => setDraft({ repoId: repo.id, text: next })}
            onBlur={(event) => {
              const next = event.currentTarget.value.trim()
              if (next !== (saved ?? '')) {
                void updateRepo(repo.id, { branchPrefix: next || null })
              }
            }}
            className="h-9 text-sm"
          />
          <BranchPrefixFeedback rawPrefix={text} hostPlatform={null} />
        </>
      ) : null}
    </SearchableSetting>
  )
}
