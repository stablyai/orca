import { useRef, useState } from 'react'
import { Check, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useBotSettingsLeaveGuard } from '@/components/bots/settings-view/bot-settings-leave-guard'
import { useTranslate } from '@/i18n/use-translate'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import { BotFileChangedNotice } from './BotFileChangedNotice'
import { BotSoulPreview } from './BotSoulPreview'
import type { BotHomeFile } from './use-bot-home-file'
import { type SoulOwner, useBotSoulDraft } from './bot-soul-draft'
import { useSaveOnClose } from './use-save-on-close'

const SOUL_FILE = 'SOUL.md'

/** SOUL.md editorial document card: Read preview by default, Edit saves on blur and close. */
export function BotSoulEditor({
  owner,
  file,
  label,
  onOpenAsFile,
  defaultMode
}: {
  owner: SoulOwner
  file: BotHomeFile & { disk: string }
  label: string
  onOpenAsFile?: () => void
  defaultMode?: 'read' | 'edit'
}): React.JSX.Element {
  const t = useTranslate()
  const offline = useBotHostOffline(owner.hostId)
  const confirm = useConfirmationDialog()
  const {
    text: draft,
    dirty,
    saving,
    failed,
    conflict: changedOnDisk,
    change,
    discard,
    save
  } = useBotSoulDraft(owner, file)
  const editVersion = useRef(0)
  const [mode, setMode] = useState<'read' | 'edit'>(
    defaultMode ?? (dirty || !file.disk.trim() ? 'edit' : 'read')
  )
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const readRef = useRef<HTMLButtonElement | null>(null)
  const effectiveMode = changedOnDisk || failed ? 'edit' : mode
  const needsSave = dirty && draft !== saving && !changedOnDisk
  useSaveOnClose(needsSave && !failed ? () => void save() : null)

  const enterEdit = (): void => {
    setMode('edit')
    requestAnimationFrame(() => textareaRef.current?.focus())
  }
  const enterRead = (): void => {
    if (needsSave) {
      void save()
    }
    setMode('read')
  }

  // Back can follow blur before the host reports a conflict. Wait for that exact save before leaving.
  const saveBeforeLeaving = async (expected?: string): Promise<boolean> => {
    const version = editVersion.current
    const isCurrent = (): boolean => readRef.current !== null && version === editVersion.current
    const result = await save(expected)
    if (!isCurrent()) {
      return false
    }
    if (result !== 'failed') {
      return result === 'saved'
    }
    const close = await confirm({
      title: t('settings.bots.fileSaveFailed', "Couldn't save the file"),
      description: t('editor.reloadFromDisk.editsKept', 'Unsaved edits in {{value0}} are kept', {
        value0: SOUL_FILE
      }),
      confirmLabel: t('common.close', 'Close'),
      cancelLabel: t('bots.teamShare.keepEditing', 'Keep editing'),
      initialFocus: 'cancel',
      ignoresOpeningGesture: 'buttons'
    })
    return close && isCurrent()
  }

  useBotSettingsLeaveGuard(
    changedOnDisk && !offline
      ? async () => {
          const overwrite = await confirm({
            title: t('settings.bots.fileChangedOnDisk', '{{file}} changed on disk.', {
              file: SOUL_FILE
            }),
            description: t(
              'auto.components.editor.ExternalFileChangeBanner.7c41e90d12',
              'This file changed on disk while you have unsaved edits. Overwrite replaces the newer disk content.'
            ),
            confirmLabel: t(
              'auto.components.editor.ExternalFileChangeBanner.overwrite',
              'Overwrite'
            ),
            initialFocus: 'cancel',
            ignoresOpeningGesture: 'buttons'
          })
          return overwrite && saveBeforeLeaving(file.disk)
        }
      : dirty || saving !== null
        ? saveBeforeLeaving
        : null
  )

  const lines = draft ? draft.split('\n').length : 0
  const words = draft.trim() ? draft.trim().split(/\s+/).length : 0
  const openAsFileLabel = t('bots.settingsView.openAsFile', 'Open as file')

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      {changedOnDisk ? (
        <BotFileChangedNotice
          fileName={SOUL_FILE}
          actions={
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving !== null}
                onClick={discard}
              >
                {t('settings.bots.useTheirs', 'Use theirs')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={saving !== null}
                onClick={() => void save(file.disk)}
              >
                {t('settings.bots.keepMine', 'Keep mine')}
              </Button>
            </>
          }
        />
      ) : null}

      <Tabs
        value={effectiveMode}
        activationMode="manual"
        onValueChange={(next) => (next === 'edit' ? enterEdit() : enterRead())}
        className="min-h-[360px] flex-1"
      >
        <div
          className={cn(
            '@container/soul flex min-h-0 flex-1 flex-col overflow-hidden rounded-[10px] transition-colors',
            effectiveMode === 'edit'
              ? 'border border-border bg-background focus-within:border-ring'
              : 'bg-foreground/[0.035]'
          )}
        >
          <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-border/60 px-2 py-1.5 @min-[260px]/soul:px-3">
            <div className="flex items-center gap-1">
              <code className="font-mono text-xs text-foreground/85">{SOUL_FILE}</code>
              {onOpenAsFile ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="muted-field-icon"
                      size="icon-xs"
                      aria-label={openAsFileLabel}
                      onClick={onOpenAsFile}
                    >
                      <ExternalLink className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {openAsFileLabel}
                  </TooltipContent>
                </Tooltip>
              ) : null}
            </div>
            <TabsList size="segmented" aria-label={t('settings.bots.soulView', 'Soul view')}>
              <TabsTrigger value="read" ref={readRef} disabled={changedOnDisk}>
                {t('settings.bots.soulRead', 'Read')}
              </TabsTrigger>
              <TabsTrigger value="edit">{t('settings.bots.soulEdit', 'Edit')}</TabsTrigger>
            </TabsList>
          </div>

          <TabsContent value="read" className="min-h-0" onDoubleClick={enterEdit}>
            <div className="scrollbar-sleek h-full overflow-y-auto p-4 wrap-anywhere">
              <BotSoulPreview content={draft} />
            </div>
          </TabsContent>
          <TabsContent value="edit" className="min-h-0">
            <div className="flex h-full px-4 py-3.5">
              <Textarea
                ref={textareaRef}
                variant="composite"
                aria-label={label}
                value={draft}
                rows={12}
                className="min-h-0 flex-1"
                onFocus={() => void file.refresh()}
                onChange={(event) => {
                  editVersion.current += 1
                  setMode('edit')
                  change(event.target.value)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !event.nativeEvent.isComposing && !changedOnDisk) {
                    event.stopPropagation()
                    readRef.current?.focus()
                    setMode('read')
                  }
                }}
                onBlur={() => {
                  if (needsSave && !failed) {
                    void save()
                  }
                }}
              />
            </div>
          </TabsContent>

          <div className="flex min-h-8 shrink-0 flex-wrap items-center justify-between gap-x-2 border-t border-border/60 px-3 py-1 text-2xs text-muted-foreground">
            <span className="tabular-nums">
              {t('settings.bots.soulStats', 'Lines {{lines}} · Words {{words}}', { lines, words })}
            </span>
            {effectiveMode === 'read' ? (
              <span className="hidden @min-[380px]/soul:inline">
                {t('settings.bots.soulDoubleClickHint', 'Double-click to edit')}
              </span>
            ) : null}
            <span role="status" className="inline-flex items-center gap-1">
              {saving !== null ? (
                <>
                  <LoadingSpinner className="size-3" />
                  {t('settings.bots.saving', 'Saving…')}
                </>
              ) : dirty ? (
                t('settings.bots.unsaved', 'Unsaved')
              ) : (
                <>
                  <Check className="size-3" />
                  {t('settings.bots.saved', 'Saved')}
                </>
              )}
            </span>
          </div>
        </div>
      </Tabs>
    </div>
  )
}
