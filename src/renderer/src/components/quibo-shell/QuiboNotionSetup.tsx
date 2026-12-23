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
  /** Leaves out taking over the shared connection while another organisation could need it. */
  keepsShared?: boolean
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
  status,
  keepsShared = false
}: SetupProps): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const own = status.scope === 'own' && status.connected
  const shared = status.scope === 'shared' && !(keepsShared && (status.candidates?.length ?? 0) > 1)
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
