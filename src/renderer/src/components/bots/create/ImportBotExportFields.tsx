// Copy the request for an export, then give the new bot the folder and optional reply.
import React, { useState } from 'react'
import { Check, ChevronRight, Copy, File, Folder, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { cn } from '@/lib/class-names'
import { getRuntimePathBasename } from '../../../../../shared/file-access/cross-platform-path'
import {
  BOT_IMPORT_EXPORT_PROMPT,
  BOT_IMPORT_REPLY_MAX
} from '../../../../../shared/bots/create/bot-import'

export type ImportBotExport = { folder: string | null; files: string[]; reply: string }

/** The folder and files the new bot reads: the folder first, or the first file when only files were dropped. */
export function exportImportPaths(
  value: ImportBotExport
): { path: string; files: string[] } | null {
  const [first, ...rest] = value.folder ? [value.folder, ...value.files] : value.files
  return first ? { path: first, files: rest } : null
}

function droppedPaths(event: React.DragEvent): string[] {
  const getPath = window.api.fs.getPathForFile
  if (!getPath) {
    return []
  }
  return [...event.dataTransfer.files].map((file) => getPath(file)).filter(Boolean)
}

function Step({
  n,
  done,
  title,
  children
}: {
  n: number
  done: boolean
  title: string
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <li className="flex gap-2.5">
      <span
        data-done={done || undefined}
        className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-2xs font-semibold text-muted-foreground data-[done]:bg-secondary data-[done]:text-secondary-foreground"
      >
        {done ? <Check className="size-3.5" /> : n}
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="text-sm font-medium">{title}</p>
        {children}
      </div>
    </li>
  )
}

function PathChip({
  path,
  folder,
  onRemove
}: {
  path: string
  folder: boolean
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = folder ? Folder : File
  const basename = getRuntimePathBasename(path) || path
  const remove = t('bots.import.removePath', 'Remove {{name}}', { name: basename })
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border py-1 pr-1 pl-2.5 text-xs">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-mono" title={path}>
        {basename}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={remove}
            onClick={onRemove}
          >
            <X />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {remove}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

export function ImportBotExportFields({
  attempted,
  value,
  onChange,
  disabled = false
}: {
  attempted?: boolean
  value: ImportBotExport
  disabled?: boolean
  onChange: (value: ImportBotExport) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const [dragging, setDragging] = useState(false)
  const pick = async (): Promise<void> => {
    try {
      const folder = await window.api.repos.pickFolder()
      if (folder) {
        onChange({ ...value, folder })
      }
    } catch (error) {
      toast.error(readIpcErrorDetail(error) ?? String(error))
    }
  }
  const chosen = exportImportPaths(value) !== null
  return (
    <fieldset disabled={disabled} className="min-w-0 border-t border-border pt-4">
      <ol className="space-y-4">
        <Step
          n={1}
          done={copied}
          title={t('bots.import.sendStep', 'Send your old bot this message')}
        >
          <Collapsible>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => {
                  // The main process's clipboard: it takes the text even when the window lacks focus.
                  void window.api.ui.writeClipboardText(BOT_IMPORT_EXPORT_PROMPT).then(
                    () => setCopied(true),
                    (error: unknown) =>
                      toast.error(t('bots.import.copyFailed', 'Failed to copy message'), {
                        description: describeClipboardWriteFailure(error)
                      })
                  )
                }}
              >
                {copied ? <Check /> : <Copy />}
                <span className="grid">
                  <span
                    aria-hidden={copied}
                    className={cn('col-start-1 row-start-1', copied && 'invisible')}
                  >
                    {t('bots.import.copyMessage', 'Copy message')}
                  </span>
                  <span
                    aria-hidden={!copied}
                    className={cn('col-start-1 row-start-1', !copied && 'invisible')}
                  >
                    {t('bots.import.copied', 'Copied')}
                  </span>
                </span>
              </Button>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost-muted" size="xs" className="group">
                  <ChevronRight className="transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
                  {t('bots.import.preview', 'Preview')}
                </Button>
              </CollapsibleTrigger>
            </div>
            <CollapsibleContent animation="height">
              <p className="mt-1.5 rounded-lg border border-border px-2.5 py-2 text-xs text-muted-foreground select-text">
                {BOT_IMPORT_EXPORT_PROMPT}
              </p>
            </CollapsibleContent>
          </Collapsible>
        </Step>
        <Step n={2} done={chosen} title={t('bots.import.addStep', 'Add the folder it made')}>
          <div
            onDragOver={(event) => {
              event.preventDefault()
              if (disabled) {
                return
              }
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
              event.preventDefault()
              if (disabled) {
                return
              }
              setDragging(false)
              const paths = droppedPaths(event)
              if (paths.length) {
                onChange({ ...value, files: [...new Set([...value.files, ...paths])] })
              }
            }}
            data-dragging={dragging || undefined}
            className="space-y-1.5 rounded-lg data-[dragging]:bg-accent"
          >
            {value.folder ? (
              <PathChip
                path={value.folder}
                folder
                onRemove={() => onChange({ ...value, folder: null })}
              />
            ) : null}
            {value.files.map((file) => (
              <PathChip
                key={file}
                path={file}
                folder={false}
                onRemove={() =>
                  onChange({ ...value, files: value.files.filter((other) => other !== file) })
                }
              />
            ))}
            {chosen ? null : (
              <p
                aria-invalid={attempted}
                className="rounded-lg border border-dashed border-input aria-invalid:border-destructive px-2.5 py-2.5 text-center text-xs text-muted-foreground"
              >
                {t('bots.import.dropHint', 'Drop it here, or')}{' '}
                <Button type="button" variant="link" size="inlineText" onClick={() => void pick()}>
                  {t('bots.import.chooseFolder', 'choose a folder…')}
                </Button>
              </p>
            )}
            {!chosen && attempted ? (
              <p role="alert" className="text-xs text-destructive">
                {t('bots.import.chooseExport', 'Choose a folder or drop the exported files here.')}
              </p>
            ) : null}
          </div>
          {chosen ? (
            <Textarea
              rows={3}
              maxLength={BOT_IMPORT_REPLY_MAX}
              value={value.reply}
              onChange={(event) => onChange({ ...value, reply: event.target.value })}
              aria-label={t('bots.import.replyLabel', 'Its reply')}
              placeholder={t('bots.import.replyPlaceholder', 'Paste its reply, if it wrote one')}
            />
          ) : null}
        </Step>
      </ol>
    </fieldset>
  )
}
