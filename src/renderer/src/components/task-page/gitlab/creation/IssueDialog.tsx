import { useId } from 'react'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import RepoBadgeLabel from '@/components/repo/RepoBadgeLabel'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { LoaderCircle } from 'lucide-react'
import { getRepoHostIdentity } from '../../../../../../shared/repository/repo-host-identity'

export function TaskPageGitLabIssueDialog({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const projectSelectId = useId()
  const titleInputId = useId()
  const descriptionInputId = useId()
  const {
    submitShortcutLabel,
    selectedRepos,
    newGitLabIssueOpen,
    setNewGitLabIssueOpen,
    newGitLabIssueTitle,
    setNewGitLabIssueTitle,
    newGitLabIssueBody,
    setNewGitLabIssueBody,
    newGitLabIssueSubmitting,
    setNewGitLabIssueRepoKey,
    newGitLabIssueTargetRepo,
    handleCreateNewGitLabIssue
  } = model
  const submit = () => {
    void handleCreateNewGitLabIssue()
  }
  return (
    <Dialog
      open={newGitLabIssueOpen}
      onOpenChange={(open) => {
        if (!newGitLabIssueSubmitting) {
          setNewGitLabIssueOpen(open)
        }
      }}
    >
      <DialogContent
        className="sm:max-w-2xl"
        onKeyDown={(event) => {
          // Why: the title's Enter handler already submitted when it prevented the default.
          if (!event.defaultPrevented && isScreenSubmitShortcut(event)) {
            event.preventDefault()
            submit()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.TaskPage.newGitLabIssue', 'New GitLab issue')}
          </DialogTitle>
          <DialogDescription>
            {newGitLabIssueTargetRepo
              ? t('auto.components.TaskPage.filingInTarget', 'Filing in {{target}}', {
                  target: newGitLabIssueTargetRepo.displayName
                })
              : t('auto.components.TaskPage.filingInThisRepository', 'Filing in this repository')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {selectedRepos.length > 1 ? (
            <div className="flex flex-col gap-1">
              <label
                htmlFor={projectSelectId}
                className="text-[11px] font-medium text-muted-foreground"
              >
                {t('auto.components.TaskPage.00022ec0ba', 'Project')}
              </label>
              <Select
                value={
                  newGitLabIssueTargetRepo
                    ? getRepoHostIdentity(newGitLabIssueTargetRepo)
                    : undefined
                }
                onValueChange={(key) => {
                  const repo = selectedRepos.find((r) => getRepoHostIdentity(r) === key)
                  setNewGitLabIssueRepoKey(repo ? getRepoHostIdentity(repo) : null)
                }}
                disabled={newGitLabIssueSubmitting}
              >
                <SelectTrigger id={projectSelectId}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {selectedRepos.map((r) => (
                    <SelectItem key={getRepoHostIdentity(r)} value={getRepoHostIdentity(r)}>
                      <RepoBadgeLabel name={r.displayName} color={r.badgeColor} repo={r} />
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          <div className="flex flex-col gap-1">
            <label htmlFor={titleInputId} className="text-[11px] font-medium text-muted-foreground">
              {t('auto.components.TaskPage.16cba35bee', 'Title')}
            </label>
            <Input
              id={titleInputId}
              required
              aria-required
              autoFocus
              value={newGitLabIssueTitle}
              onChange={(e) => setNewGitLabIssueTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
              placeholder={t('auto.components.TaskPage.578f730c16', 'Short summary')}
              disabled={newGitLabIssueSubmitting}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor={descriptionInputId}
              className="text-[11px] font-medium text-muted-foreground"
            >
              {t('auto.components.TaskPage.7f3f7b4c18', 'Description (optional, markdown)')}
            </label>
            <ImeTextarea
              id={descriptionInputId}
              value={newGitLabIssueBody}
              onChange={(e) => setNewGitLabIssueBody(e.target.value)}
              placeholder={t('auto.components.TaskPage.34d97ca682', "What's going on?")}
              disabled={newGitLabIssueSubmitting}
              rows={8}
              className="min-h-40 w-full resize-y rounded-md border border-input bg-transparent px-2.5 py-1.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50"
            />
          </div>
          <p className="text-[10px] text-muted-foreground">
            {t('auto.components.TaskPage.shortcutToSubmit', '{{shortcut}} to submit.', {
              shortcut: submitShortcutLabel
            })}
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setNewGitLabIssueOpen(false)}
            disabled={newGitLabIssueSubmitting}
          >
            {t('auto.components.TaskPage.ff69a30681', 'Cancel')}
          </Button>
          <Button
            onClick={submit}
            disabled={
              !newGitLabIssueTargetRepo || !newGitLabIssueTitle.trim() || newGitLabIssueSubmitting
            }
          >
            {newGitLabIssueSubmitting ? (
              <>
                <LoaderCircle className="size-4 animate-spin" />
                {t('auto.components.TaskPage.8ff6fdc368', 'Creating…')}
              </>
            ) : (
              t('auto.components.TaskPage.e15ba2d2eb', 'Create issue')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
