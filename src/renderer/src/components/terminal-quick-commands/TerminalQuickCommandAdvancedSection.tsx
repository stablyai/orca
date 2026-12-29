import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TerminalQuickCommand } from '../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import type { getTerminalQuickCommandScope } from '../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { TerminalQuickCommandScopeField } from './TerminalQuickCommandScopeField'
import type { RepoMarkRepo } from '@/components/repo/RepoMark'

type TerminalQuickCommandAdvancedSectionProps = {
  disabled: boolean
  repos: readonly (RepoMarkRepo & Pick<Repo, 'path'>)[]
  advancedOpen: boolean
  selectedScope: ReturnType<typeof getTerminalQuickCommandScope>
  selectedRepo: Pick<Repo, 'id' | 'displayName' | 'path' | 'badgeColor'> | null
  selectedRepoId: string
  selectedRepoMissing: boolean
  showFilePlaceholders: boolean
  selectedFolderName: string | undefined
  lastRepoScopeIdRef: MutableRefObject<string | null>
  setAdvancedOpen: Dispatch<SetStateAction<boolean>>
  setDraft: Dispatch<SetStateAction<TerminalQuickCommand>>
}

function getScopeSummaryLabel(
  {
    selectedScope,
    selectedRepo
  }: {
    selectedScope: ReturnType<typeof getTerminalQuickCommandScope>
    selectedRepo: Pick<Repo, 'displayName' | 'path'> | null
  },
  t: Translate = translate
): string {
  if (selectedScope.type === 'global') {
    return t(
      'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.b83efc79e2',
      'Global'
    )
  }
  if (selectedRepo) {
    return selectedRepo.displayName || selectedRepo.path
  }
  return t(
    'auto.components.terminal.quick.commands.TerminalQuickCommandScopeField.3834d24243',
    'Project'
  )
}

export function TerminalQuickCommandAdvancedSection({
  disabled,
  repos,
  advancedOpen,
  selectedScope,
  selectedRepo,
  selectedRepoId,
  selectedRepoMissing,
  showFilePlaceholders,
  selectedFolderName,
  lastRepoScopeIdRef,
  setAdvancedOpen,
  setDraft
}: TerminalQuickCommandAdvancedSectionProps): React.JSX.Element {
  const t = useTranslate()
  const scopeSummary = getScopeSummaryLabel({ selectedScope, selectedRepo }, t)

  return (
    <div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setAdvancedOpen((current) => !current)}
        className="-ml-2 max-w-full min-w-0 text-xs"
        aria-expanded={advancedOpen}
      >
        <span className="shrink-0">
          {t(
            'auto.components.terminal.quick.commands.TerminalQuickCommandDialog.925b8e0f6e',
            'Advanced'
          )}
        </span>
        {/* Why: a repo display name or path can be arbitrarily long; truncate instead of widening the toggle. */}
        {!advancedOpen ? (
          <span className="min-w-0 truncate font-normal text-muted-foreground">
            · {scopeSummary}
          </span>
        ) : null}
        <ChevronDown
          className={cn(
            'size-4 transition-transform motion-reduce:transition-none',
            advancedOpen && 'rotate-180'
          )}
        />
      </Button>

      <div
        className={cn(
          'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none',
          advancedOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        )}
        aria-hidden={!advancedOpen}
        inert={!advancedOpen}
      >
        <div className="min-h-0">
          <div
            className={cn(
              'space-y-4 px-1 pt-1 pb-1 transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
              advancedOpen
                ? 'translate-y-0 opacity-100 delay-200'
                : '-translate-y-1 opacity-0 delay-0'
            )}
          >
            <TerminalQuickCommandScopeField
              disabled={disabled}
              repos={repos}
              selectedScope={selectedScope}
              selectedRepoId={selectedRepoId}
              selectedRepoMissing={selectedRepoMissing}
              selectedFolderName={selectedFolderName}
              lastRepoScopeId={lastRepoScopeIdRef.current}
              rememberRepoScopeId={(repoId) => {
                lastRepoScopeIdRef.current = repoId
              }}
              setDraft={setDraft}
            />
            {showFilePlaceholders ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'components.terminal.quickCommands.filePlaceholderHelp',
                  'Editor path tokens: ${file}, ${relativeFile}, ${fileBasename}, ${fileDirname}, ${workspaceFolder}. Quote paths that may contain spaces, for example python "${file}". If a file token is used and no editor file is open, the command is not sent.'
                )}
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
