import type React from 'react'
import { useId, useState } from 'react'
import { Loader2, X } from 'lucide-react'
import type { NotionConnectionStatus } from '../../../../shared/notion/notion-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NotionIcon } from '@/components/icons/NotionIcon'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { assignNotionConnection } from './quibo-notion-assign'
import type { QuiboOrgNotion } from './quibo-org-notion'
import { useQuiboDismissed } from './use-quibo-dismissed'

function NotionBar({
  testId,
  title,
  titleId,
  description,
  error,
  children,
  onDismiss
}: {
  testId: string
  title: string
  titleId?: string
  description: string
  error?: string | null
  children: React.ReactNode
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <section
      data-testid={testId}
      className="m-2 flex flex-none flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card px-3.5 py-2.5"
    >
      <NotionIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-48 flex-1">
        <p id={titleId} className="text-sm font-medium text-foreground">
          {title}
        </p>
        <p className="text-xs text-muted-foreground">{description}</p>
        {error ? (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        {children}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t('quibo.shell.notion.dismiss', 'Dismiss')}
          onClick={onDismiss}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </section>
  )
}

function NotionOwnerPrompt({
  target,
  workspace,
  candidates
}: {
  target: RuntimeClientTarget
  workspace: NonNullable<NotionConnectionStatus['workspace']>
  candidates: NonNullable<NotionConnectionStatus['candidates']>
}): React.JSX.Element | null {
  const t = useTranslate()
  const titleId = useId()
  const [chosen, setChosen] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { dismissed, dismiss } = useQuiboDismissed(
    `quibo.notionOwnerPrompt.${target.kind === 'environment' ? target.environmentId : 'local'}.${workspace.botId}`
  )
  if (dismissed) {
    return null
  }
  const save = async (): Promise<void> => {
    setSaving(true)
    setError(await assignNotionConnection(target, chosen))
    setSaving(false)
  }
  return (
    <NotionBar
      testId="quibo-notion-owner-prompt"
      title={t('quibo.shell.notion.ownerTitle', 'Which organisation uses this Notion connection?')}
      titleId={titleId}
      description={
        workspace.workspaceName
          ? t(
              'quibo.shell.notion.ownerDescriptionNamed',
              'Workspace: {{workspace}}. The other organisations can then connect their own.',
              { workspace: workspace.workspaceName }
            )
          : t(
              'quibo.shell.notion.ownerDescription',
              'The other organisations can then connect their own.'
            )
      }
      error={error}
      onDismiss={dismiss}
    >
      <Select value={chosen} onValueChange={setChosen} disabled={saving}>
        <SelectTrigger size="sm" className="w-48" aria-labelledby={titleId}>
          <SelectValue
            placeholder={t('quibo.shell.notion.ownerPlaceholder', 'Choose organisation')}
          />
        </SelectTrigger>
        <SelectContent>
          {candidates.map(({ id, name }) => (
            <SelectItem key={id} value={id}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        type="button"
        size="sm"
        disabled={chosen === '' || saving}
        onClick={() => void save()}
      >
        {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
        {t('quibo.shell.notion.ownerSave', 'Save')}
      </Button>
    </NotionBar>
  )
}

function NotionConnectBar({
  organisationId,
  organisationName,
  chooseDatabase,
  onSetUp
}: {
  organisationId: string
  organisationName: string
  chooseDatabase: boolean
  onSetUp: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { dismissed, dismiss } = useQuiboDismissed(
    `quibo.notionConnectBar.${organisationId}${chooseDatabase ? '.database' : ''}`
  )
  if (dismissed) {
    return null
  }
  const title = chooseDatabase
    ? t('quibo.shell.notion.databaseTitle', 'Choose a Notion database')
    : t('quibo.shell.notion.connectTitle', 'Connect Notion')
  return (
    <NotionBar
      testId="quibo-notion-connect-bar"
      title={title}
      description={
        chooseDatabase
          ? t(
              'quibo.shell.notion.databaseDescription',
              'Notion is connected. Pick the database that holds the tasks of {{organisation}}.',
              { organisation: organisationName }
            )
          : t(
              'quibo.shell.notion.connectDescription',
              'Show the Notion tasks of {{organisation}} here.',
              { organisation: organisationName }
            )
      }
      onDismiss={dismiss}
    >
      <Button type="button" size="sm" onClick={onSetUp}>
        {chooseDatabase ? t('quibo.shell.notion.databaseAction', 'Choose database') : title}
      </Button>
    </NotionBar>
  )
}

/** At most one line above the task list: whose the old connection is, or what is left to set up. */
export function QuiboNotionBar({
  target,
  organisationName,
  notion,
  unmapped,
  onSetUp
}: {
  target: RuntimeClientTarget
  organisationName: string
  notion: QuiboOrgNotion
  unmapped: boolean
  onSetUp: () => void
}): React.JSX.Element | null {
  const { organisationId, status, needsConnection } = notion
  if (!organisationId || !status) {
    return null
  }
  if (status.scope === 'shared') {
    return status.candidates && status.workspace ? (
      <NotionOwnerPrompt
        target={target}
        workspace={status.workspace}
        candidates={status.candidates}
      />
    ) : null
  }
  return needsConnection || unmapped ? (
    <NotionConnectBar
      organisationId={organisationId}
      organisationName={organisationName}
      chooseDatabase={!needsConnection}
      onSetUp={onSetUp}
    />
  ) : null
}
