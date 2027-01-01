import type { TaskPageGroups } from '../../task-page-groups'
import { useFieldError } from '@/components/ui/field-error'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverClose, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { ChevronDown, Check, X, LoaderCircle } from 'lucide-react'
import { TaskPageLinearIssueAttributes } from './IssueAttributes'
export function TaskPageLinearIssueDialog({
  groups
}: {
  groups: Pick<TaskPageGroups, 'taskPage' | 'linearTeams' | 'newLinearIssue' | 'linearIssueActions'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { submitShortcutLabel } = groups.taskPage
  const { availableTeams } = groups.linearTeams
  const {
    newLinearIssueOpen,
    setNewLinearIssueOpen,
    newLinearIssueTitle,
    setNewLinearIssueTitle,
    newLinearIssueBody,
    setNewLinearIssueBody,
    newLinearIssueTeamId,
    setNewLinearIssueTeamId,
    newLinearIssueSubmitting,
    newLinearIssueTargetTeam
  } = groups.newLinearIssue
  const { newLinearIssueTeamMismatch, handleCreateNewLinearIssue } = groups.linearIssueActions
  const team = useFieldError(
    newLinearIssueTeamMismatch &&
      t(
        'auto.components.TaskPage.1e1b2ad8f2',
        'Select a team from the project workspace before filing this issue.'
      )
  )
  return (
    <Dialog
      open={newLinearIssueOpen}
      onOpenChange={(open) => {
        if (!newLinearIssueSubmitting) {
          setNewLinearIssueOpen(open)
        }
      }}
    >
      <DialogContent
        showCloseButton={false}
        scrollable
        className="sm:max-w-2xl bg-background border-border shadow-2xl p-0 overflow-hidden flex flex-col gap-0 rounded-xl"
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            void handleCreateNewLinearIssue()
          }
        }}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border/60 px-5 py-3 bg-muted/10">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              {t('auto.components.TaskPage.c11105dac5', 'New Issue')}
            </span>
            <span className="text-muted-foreground/40 text-xs">/</span>
            {availableTeams.length > 1 ? (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    {...team.props}
                    variant={newLinearIssueTeamMismatch ? 'ghost-destructive' : 'ghost'}
                    size="xs"
                  >
                    {newLinearIssueTargetTeam?.key ??
                      t('auto.components.TaskPage.d7f16d0e32', 'Select Team')}
                    <ChevronDown className="size-3 text-muted-foreground" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="w-64 p-1 popover-scroll-content scrollbar-sleek"
                >
                  <div className="text-[10px] font-semibold text-muted-foreground px-2 py-1.5 uppercase tracking-wider">
                    {t('auto.components.TaskPage.4f3cb99f41', 'Switch Team')}
                  </div>
                  {availableTeams.map((team) => (
                    <PopoverClose
                      key={team.id}
                      type="button"
                      onClick={() => setNewLinearIssueTeamId(team.id)}
                      className={`w-full flex items-center justify-between text-left px-2 py-1.5 text-xs rounded-sm hover:bg-muted transition-colors ${newLinearIssueTeamId === team.id ? 'bg-muted font-medium' : ''}`}
                    >
                      <span>
                        {team.key} — {team.name}
                      </span>
                      {newLinearIssueTeamId === team.id && <Check className="size-3" />}
                    </PopoverClose>
                  ))}
                </PopoverContent>
              </Popover>
            ) : (
              <span
                {...team.props}
                className="text-xs font-medium text-foreground aria-invalid:text-destructive"
              >
                {newLinearIssueTargetTeam?.key ?? ''} — {newLinearIssueTargetTeam?.name ?? ''}
              </span>
            )}
          </div>
          <button
            type="button"
            aria-label={t('auto.components.TaskPage.b6795e65fd', 'Close')}
            onClick={() => setNewLinearIssueOpen(false)}
            className="text-muted-foreground hover:text-foreground p-1 rounded-md transition-colors"
            disabled={newLinearIssueSubmitting}
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-sleek px-6 py-4 gap-3">
          {team.hint}
          <ImeInput
            autoFocus
            value={newLinearIssueTitle}
            onChange={(e) => setNewLinearIssueTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                // The dialog submits on Ctrl/Cmd+Enter, which this Enter can be.
                e.stopPropagation()
                void handleCreateNewLinearIssue()
              }
            }}
            placeholder={t('auto.components.TaskPage.d9151fd4e9', 'Issue title')}
            disabled={newLinearIssueSubmitting}
            className="text-lg font-semibold bg-transparent border-none outline-none focus:outline-none focus:ring-0 focus-visible:ring-0 p-0 placeholder:text-muted-foreground text-foreground w-full"
          />

          <textarea
            value={newLinearIssueBody}
            onChange={(e) => setNewLinearIssueBody(e.target.value)}
            placeholder={t('auto.components.TaskPage.9bc8aea407', 'Add description...')}
            rows={5}
            disabled={newLinearIssueSubmitting}
            className="shrink-0 w-full min-w-0 text-sm bg-transparent border-none outline-none focus:outline-none focus:ring-0 focus-visible:ring-0 p-0 placeholder:text-muted-foreground text-foreground resize-none max-h-60 overflow-y-auto scrollbar-sleek py-1"
          />

          <TaskPageLinearIssueAttributes groups={groups} />
        </div>

        <div className="flex shrink-0 items-center justify-between border-t border-border/60 px-6 py-4 bg-muted/5">
          <span className="text-[10px] text-muted-foreground/60 font-medium">
            {t('auto.components.TaskPage.shortcutToSubmit', '{{shortcut}} to submit.', {
              shortcut: submitShortcutLabel
            })}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setNewLinearIssueOpen(false)}
              disabled={newLinearIssueSubmitting}
              className="text-xs h-8 text-muted-foreground hover:text-foreground"
            >
              {t('auto.components.TaskPage.ff69a30681', 'Cancel')}
            </Button>
            <Button
              size="sm"
              onClick={() => void handleCreateNewLinearIssue()}
              disabled={
                !newLinearIssueTargetTeam ||
                newLinearIssueTeamMismatch ||
                !newLinearIssueTitle.trim() ||
                newLinearIssueSubmitting
              }
              className="text-xs h-8 bg-foreground text-background hover:bg-foreground/90 disabled:opacity-50"
            >
              {newLinearIssueSubmitting ? (
                <>
                  <LoaderCircle className="size-3.5 animate-spin mr-1" />
                  {t('auto.components.TaskPage.8ff6fdc368', 'Creating…')}
                </>
              ) : (
                t('auto.components.TaskPage.e15ba2d2eb', 'Create issue')
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
