import type React from 'react'
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { NotionConnectionStatus } from '../../../../shared/notion/notion-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { notionDisconnect } from '@/runtime/notion/runtime-notion-client'
import { NotionConnectForm } from '../settings/notion/NotionConnectForm'
import { NotionMappingEditor } from '../settings/notion/NotionMappingEditor'
import { TaskSourceStepRow } from '../settings/tasks/TaskSourceStepRow'
import { assignNotionConnection } from './quibo-notion-assign'

type SetupProps = {
  target: RuntimeClientTarget
  organisationId: string
  organisationName: string
  status: NotionConnectionStatus
}

async function disconnectNotion(
  target: RuntimeClientTarget,
  organisationId: string
): Promise<string | null> {
  try {
    await notionDisconnect(target, organisationId)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** One organisation's connection: paste a token, then pick a database. */
export function QuiboNotionSetupSteps({
  target,
  organisationId,
  organisationName,
  status
}: SetupProps): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const own = status.scope === 'own' && status.connected
  const shared = status.scope === 'shared'
  const run = async (task: Promise<string | null>): Promise<void> => {
    setBusy(true)
    setError(null)
    setError(await task)
    setBusy(false)
  }
  const workspace = status.workspace?.workspaceName
  const action = own
    ? {
        label: t('components.NotionSetupSteps.disconnect', 'Disconnect'),
        start: () => disconnectNotion(target, organisationId)
      }
    : shared
      ? {
          label: t('quibo.shell.notion.useShared', 'Use it for {{organisation}} only', {
            organisation: organisationName
          }),
          start: () => assignNotionConnection(target, organisationId)
        }
      : null

  return (
    <ol className="divide-y divide-border/50">
      <TaskSourceStepRow
        index={1}
        state={own ? 'done' : 'in-progress'}
        title={t('quibo.shell.notion.connectTitle', 'Connect Notion')}
        description={
          own
            ? workspace
              ? t('quibo.shell.notion.connectedTo', 'Connected to {{workspace}}.', { workspace })
              : t('components.NotionSetupSteps.connected', 'Connected.')
            : shared
              ? t(
                  'quibo.shell.notion.sharedDescription',
                  'This computer has one Notion connection that belongs to no organisation yet. Use it for {{organisation}}, or paste the token of another one.',
                  { organisation: organisationName }
                )
              : t(
                  'components.NotionSetupSteps.connectHint',
                  'Paste the token of a Notion internal integration.'
                )
        }
      >
        <div className="space-y-2 pt-1">
          {action ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void run(action.start())}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {action.label}
            </Button>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {own ? null : <NotionConnectForm target={target} organisationId={organisationId} />}
        </div>
      </TaskSourceStepRow>
      <TaskSourceStepRow
        index={2}
        state={own ? 'in-progress' : 'pending'}
        title={t('components.NotionSetupSteps.mappingTitle', 'Choose a task database')}
        description={t(
          'quibo.shell.notion.mappingDescription',
          'The database that holds the tasks of {{organisation}}.',
          { organisation: organisationName }
        )}
      >
        {own ? (
          <NotionMappingEditor
            target={target}
            organisationId={organisationId}
            repoId={null}
            emptyLabel={t('components.NotionSetupSteps.noDatabase', 'No database')}
          />
        ) : null}
      </TaskSourceStepRow>
    </ol>
  )
}

export function QuiboNotionSetupDialog({
  onClose,
  ...setup
}: SetupProps & { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent scrollable data-testid="quibo-notion-setup">
        <DialogHeader>
          <DialogTitle>
            {t('quibo.shell.notion.setupTitle', 'Notion for {{organisation}}', {
              organisation: setup.organisationName
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'quibo.shell.notion.setupDescription',
              'Other organisations keep their own connection. The token is stored encrypted on the computer that runs this organisation.'
            )}
          </DialogDescription>
        </DialogHeader>
        <QuiboNotionSetupSteps {...setup} />
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t('quibo.shell.notion.done', 'Done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The welcome screen's last step, once an organisation is connected. */
export function QuiboWelcomeNotionStep({
  onClose,
  ...setup
}: SetupProps & { onClose: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      data-testid="quibo-welcome-notion"
      aria-label={t('quibo.shell.notion.connectTitle', 'Connect Notion')}
      className="flex min-h-0 flex-1 overflow-auto px-8 py-10 scrollbar-sleek"
    >
      <div className="m-auto w-full max-w-[640px]">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('quibo.shell.welcome.notionTitle', '{{organisation}} is connected', {
            organisation: setup.organisationName
          })}
        </h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {t(
            'quibo.shell.welcome.notionIntro',
            'Connect Notion to see its tasks in Quibo. You can also do this later in Tasks.'
          )}
        </p>
        <div className="mt-6 rounded-xl border border-border bg-card px-4 py-1">
          <QuiboNotionSetupSteps {...setup} />
        </div>
        <div className="mt-4 flex justify-end">
          <Button
            type="button"
            size="sm"
            variant={setup.status.connected ? 'default' : 'ghost'}
            onClick={onClose}
          >
            {setup.status.connected
              ? t('quibo.shell.notion.done', 'Done')
              : t('quibo.shell.welcome.notionSkip', 'Skip for now')}
          </Button>
        </div>
      </div>
    </section>
  )
}
