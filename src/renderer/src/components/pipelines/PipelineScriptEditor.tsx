import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { commandScriptEditLimit } from '../../../../shared/pipelines/v3/workflow-command-preparation'

export function PipelineScriptEditor({
  workspacePath,
  draft,
  existing,
  disabled,
  onWrite
}: {
  workspacePath: string
  draft?: string
  existing?: { path: string; text: string }
  disabled: boolean
  onWrite: (path: string, text: string) => Promise<string | undefined>
}) {
  const t = useTranslate()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [path, setPath] = useState(existing?.path ?? '')
  const [text, setText] = useState(existing?.text ?? draft ?? '')
  const [error, setError] = useState<string>()
  const [writing, setWriting] = useState(false)

  async function write() {
    setWriting(true)
    const problem = await onWrite(path, text)
    setError(problem)
    setWriting(false)
    if (!problem) {
      setOpen(false)
      if (!existing) {
        setPath('')
        setText(draft ?? '')
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={disabled}>
          {existing
            ? t('pipelines.command.editScript', 'Edit script…')
            : draft
              ? t('pipelines.command.writeDraft', 'Write and pin script…')
              : t('pipelines.command.newScript', 'Write a new script…')}
        </Button>
      </DialogTrigger>
      <DialogContent size="form" surface="security" busy={writing} scrollable>
        <DialogHeader>
          <DialogTitle>
            {existing
              ? t('pipelines.command.editScriptTitle', 'Edit workspace script')
              : t('pipelines.command.writeScriptTitle', 'Write a new workspace script')}
          </DialogTitle>
          <DialogDescription>
            {existing
              ? t(
                  'pipelines.command.editScriptDescription',
                  'Save replaces the selected workspace file and updates this draft’s pin. Orca checks for external changes first.'
                )
              : t(
                  'pipelines.command.newScriptDescription',
                  'Save creates a new file in this workspace and pins it in the draft.'
                )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (!disabled && !writing && path && text) {
              void write()
            }
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={`${id}-path`}>
              {existing
                ? t('pipelines.command.script', 'Workspace-relative script path')
                : t('pipelines.command.newScriptPath', 'New workspace-relative script path')}
            </Label>
            <p className="break-all font-mono text-xs text-muted-foreground">{workspacePath}</p>
            <Input
              id={`${id}-path`}
              variant="code"
              maxLength={1024}
              value={path}
              readOnly={Boolean(existing)}
              required
              placeholder={t('pipelines.command.scriptPathExample', 'scripts/check.cjs')}
              disabled={writing}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-problem` : undefined}
              onChange={(event) => {
                setPath(event.target.value)
                setError(undefined)
              }}
            />
            {error && (
              <p id={`${id}-problem`} role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-text`}>{t('pipelines.ai.scriptCode', 'Script code')}</Label>
            <Textarea
              id={`${id}-text`}
              variant="code"
              rows={8}
              value={text}
              maxLength={commandScriptEditLimit}
              disabled={writing}
              required
              onChange={(event) => {
                setText(event.target.value)
                setError(undefined)
              }}
            />
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="ghost" disabled={writing}>
                {t('pipelines.cancel', 'Cancel')}
              </Button>
            </DialogClose>
            <Button
              type="submit"
              disabled={disabled || writing || !path || !text || text === existing?.text}
            >
              {writing
                ? t('pipelines.command.writingScript', 'Writing script…')
                : t('pipelines.command.saveAndPinScript', 'Save and pin script')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
