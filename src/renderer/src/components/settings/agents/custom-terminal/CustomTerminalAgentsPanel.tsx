import { useRef, useState } from 'react'
import { Terminal } from 'lucide-react'
import type { CustomTerminalAgentSummary } from '#shared/agent-launch/catalog/custom-terminal-agent'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  CustomTerminalAgentForm,
  type CustomTerminalAgentSaveInput
} from './CustomTerminalAgentForm'
import { useTranslate } from '@/i18n/use-translate'
import { toast } from 'sonner'

export type { CustomTerminalAgentSaveInput } from './CustomTerminalAgentForm'

export type CustomTerminalAgentsPanelProps = {
  agents: readonly CustomTerminalAgentSummary[]
  capabilitySupported: boolean
  loading?: boolean
  onSave: (input: CustomTerminalAgentSaveInput) => Promise<void>
  onRemove: (id: string) => Promise<void>
}

type DialogTarget = { mode: 'new' } | { mode: 'edit'; entry: CustomTerminalAgentSummary } | null

export function CustomTerminalAgentsPanel({
  agents,
  capabilitySupported,
  loading = false,
  onSave,
  onRemove
}: CustomTerminalAgentsPanelProps): React.JSX.Element | null {
  const t = useTranslate()
  const [dialog, setDialog] = useState<DialogTarget>(null)
  const [session, setSession] = useState(0)
  const sessionRef = useRef(0)
  const [busy, setBusy] = useState(false)
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [removingId, setRemovingId] = useState<string | null>(null)

  const title = t('settings.agents.customTerminal.title', 'Custom terminal agents')
  const description = t(
    'settings.agents.customTerminal.description',
    'Run your own CLI or wrapper in a terminal tab with its own command, arguments, and environment. Terminal launches only; never used for Chat.'
  )

  const openDialog = (target: Exclude<DialogTarget, null>): void => {
    sessionRef.current += 1
    setSession(sessionRef.current)
    setBusy(false)
    setDialog(target)
  }

  const handleRemove = async (id: string): Promise<void> => {
    setRemovingId(id)
    try {
      await onRemove(id)
      setConfirmingId(null)
      setRemovingId(null)
    } catch (error) {
      setRemovingId(null)
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : t('settings.agents.customTerminal.removeFailed', 'Could not remove custom agent.')
      )
    }
  }

  return (
    <SearchableSetting
      id="custom-terminal-agents"
      title={title}
      description={description}
      keywords={[
        t('settings.agents.customTerminal.search.customAgent', 'custom agent'),
        t('settings.agents.customTerminal.search.wrapper', 'wrapper'),
        t('settings.agents.customTerminal.search.terminalCli', 'terminal cli')
      ]}
    >
      <div className="space-y-3 py-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 max-w-xl space-y-1">
            <p className="text-sm font-medium text-foreground">{title}</p>
            <p className="text-xs text-muted-foreground">{description}</p>
          </div>
          {capabilitySupported && !loading ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => openDialog({ mode: 'new' })}
            >
              {t('settings.agents.customTerminal.addButton', 'Add custom agent')}
            </Button>
          ) : null}
        </div>

        {loading ? (
          <p className="text-xs text-muted-foreground">
            {t('settings.agents.customTerminal.loading', 'Loading custom terminal agents…')}
          </p>
        ) : !capabilitySupported ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.agents.customTerminal.unsupportedHost',
              'Update Orca on this server to manage custom terminal agents.'
            )}
          </p>
        ) : agents.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
            {t(
              'settings.agents.customTerminal.empty',
              'No custom terminal agents yet. Add a wrapper CLI to launch it from the + menu or CLI.'
            )}
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {agents.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5"
              >
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <Terminal className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">
                        {entry.label}
                      </span>
                      <Badge variant="secondary">
                        {entry.promptInjectionMode === 'flag-prompt-interactive'
                          ? t(
                              'settings.agents.customTerminal.interactiveBadge',
                              '--prompt-interactive'
                            )
                          : t('settings.agents.customTerminal.positionalBadge', 'Positional')}
                      </Badge>
                    </div>
                    <code className="block truncate text-xs text-muted-foreground">
                      {entry.command}
                      {entry.args ? ` ${entry.args}` : ''}
                    </code>
                    {entry.envNames.length > 0 ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {t('settings.agents.customTerminal.envNamesPrefix', 'Variables:')}
                        {` ${entry.envNames.join(', ')}`}
                      </p>
                    ) : null}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={removingId === entry.id}
                    onClick={() => {
                      setConfirmingId(null)
                      openDialog({ mode: 'edit', entry })
                    }}
                  >
                    {t('settings.agents.customTerminal.edit', 'Edit')}
                  </Button>
                  {confirmingId === entry.id ? (
                    <>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        disabled={removingId === entry.id}
                        onClick={() => void handleRemove(entry.id)}
                      >
                        {t('settings.agents.customTerminal.confirmRemove', 'Confirm')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={removingId === entry.id}
                        onClick={() => setConfirmingId(null)}
                      >
                        {t('settings.agents.customTerminal.cancelRemove', 'Cancel')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t(
                        'settings.agents.customTerminal.deleteLabel',
                        'Delete custom agent'
                      )}
                      onClick={() => setConfirmingId(entry.id)}
                    >
                      {t('settings.agents.customTerminal.delete', 'Delete')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <CustomTerminalAgentDialog
        dialog={dialog}
        session={session}
        busy={busy}
        onClose={() => setDialog(null)}
        onSave={onSave}
        onBusyChange={setBusy}
        isCurrentSession={() => sessionRef.current === session}
      />
    </SearchableSetting>
  )
}

function CustomTerminalAgentDialog({
  dialog,
  session,
  busy,
  onClose,
  onSave,
  onBusyChange,
  isCurrentSession
}: {
  dialog: DialogTarget
  session: number
  busy: boolean
  onClose: () => void
  onSave: (input: CustomTerminalAgentSaveInput) => Promise<void>
  onBusyChange: (pending: boolean) => void
  isCurrentSession: () => boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent
        scrollable
        className="sm:max-w-lg"
        onEscapeKeyDown={(event) => {
          if (busy) {
            event.preventDefault()
          }
        }}
        onInteractOutside={(event) => {
          if (busy) {
            event.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {dialog?.mode === 'edit'
              ? t('settings.agents.customTerminal.editDialogTitle', 'Edit custom terminal agent')
              : t('settings.agents.customTerminal.addDialogTitle', 'Add custom terminal agent')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.agents.customTerminal.dialogDescription',
              'Saved on this execution host for terminal tabs only.'
            )}
          </DialogDescription>
        </DialogHeader>
        {dialog ? (
          <CustomTerminalAgentForm
            key={`${dialog.mode}:${dialog.mode === 'edit' ? dialog.entry.id : 'new'}:${session}`}
            {...(dialog.mode === 'edit' ? { entry: dialog.entry } : {})}
            onSave={onSave}
            onPendingChange={onBusyChange}
            onDone={() => {
              if (isCurrentSession()) {
                onClose()
              }
            }}
            onCancel={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
