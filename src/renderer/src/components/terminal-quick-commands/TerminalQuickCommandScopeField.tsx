import type { Dispatch, SetStateAction } from 'react'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  TerminalQuickCommand,
  TerminalQuickCommandScope
} from '../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import type { RepoMarkRepo } from '@/components/repo/RepoMark'
import { QUICK_COMMAND_TOGGLE_ITEM_CLASS } from './terminal-quick-command-toggle-style'
import { useTranslate } from '@/i18n/use-translate'

type TerminalQuickCommandScopeFieldProps = {
  disabled: boolean
  repos: readonly (RepoMarkRepo & Pick<Repo, 'path'>)[]
  selectedScope: TerminalQuickCommandScope
  selectedRepoId: string
  selectedRepoMissing: boolean
  selectedFolderName?: string
  lastRepoScopeId: string | null
  rememberRepoScopeId: (repoId: string) => void
  setDraft: Dispatch<SetStateAction<TerminalQuickCommand>>
}

function getRepoLabel(repo: Pick<Repo, 'displayName' | 'path'>): string {
  return repo.displayName || repo.path
}

export function getQuickCommandProjectScopeRepoId(
  repos: readonly Pick<Repo, 'id'>[],
  lastRepoScopeId: string | null
): string | null {
  return lastRepoScopeId ?? repos[0]?.id ?? null
}

export function TerminalQuickCommandScopeField({
  disabled,
  repos,
  selectedScope,
  selectedRepoId,
  selectedRepoMissing,
  selectedFolderName,
  lastRepoScopeId,
  rememberRepoScopeId,
  setDraft
}: TerminalQuickCommandScopeFieldProps): React.JSX.Element {
  const t = useTranslate()
  const chooseProjectLabel = t(
    'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.2496523a6f',
    'Choose project'
  )
  return (
    <div className="space-y-2">
      <Label>
        {t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.c25cf350ef',
          'Scope'
        )}
      </Label>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          disabled={disabled}
          type="single"
          aria-label={t(
            'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.c25cf350ef',
            'Scope'
          )}
          value={selectedScope.type}
          onValueChange={(value) => {
            if (value === 'global') {
              setDraft((current) => ({ ...current, scope: { type: 'global' } }))
            }
            if (value === 'repo' && selectedScope.type !== 'repo') {
              const repoId = getQuickCommandProjectScopeRepoId(repos, lastRepoScopeId)
              if (!repoId) {
                return
              }
              // Global toggling must preserve the chosen project instead of selecting the first repo.
              rememberRepoScopeId(repoId)
              setDraft((current) => ({
                ...current,
                scope: { type: 'repo', repoId }
              }))
            }
          }}
          className="justify-start"
          variant="outline"
        >
          <ToggleGroupItem value="global" className={QUICK_COMMAND_TOGGLE_ITEM_CLASS}>
            {t(
              'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.b83efc79e2',
              'Global'
            )}
          </ToggleGroupItem>
          <ToggleGroupItem
            value="repo"
            disabled={getQuickCommandProjectScopeRepoId(repos, lastRepoScopeId) === null}
            className={QUICK_COMMAND_TOGGLE_ITEM_CLASS}
          >
            {t(
              'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.3834d24243',
              'Project'
            )}
          </ToggleGroupItem>
        </ToggleGroup>
        {selectedScope.type === 'repo' && repos.length > 0 ? (
          <div className="space-y-1">
            <Select
              disabled={disabled}
              value={selectedRepoId}
              onValueChange={(repoId) => {
                rememberRepoScopeId(repoId)
                setDraft((current) => ({ ...current, scope: { type: 'repo', repoId } }))
              }}
            >
              <SelectTrigger size="sm" className="min-w-48" aria-label={chooseProjectLabel}>
                <SelectValue
                  placeholder={
                    selectedRepoMissing
                      ? t(
                          'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.2264edd5d3',
                          'Project not in list'
                        )
                      : (selectedFolderName ?? chooseProjectLabel)
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {repos.map((repo) => (
                  <SelectItem key={repo.id} value={repo.id} disabled={disabled}>
                    <RepoBadgeLabel
                      name={getRepoLabel(repo)}
                      color={repo.badgeColor}
                      repo={repo}
                      className="max-w-full"
                    />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedRepoMissing ? (
              <p className="max-w-48 text-xs text-muted-foreground">
                {t(
                  'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.2db6edede7',
                  'Saving keeps the existing project scope unless you choose another.'
                )}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
